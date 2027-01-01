import { useEffect, useMemo, useRef, useState } from 'react';
import type { FamilyData, Person } from '../types';
import type { RelativeKind } from '../lib/ops';
import { newId } from '../lib/ops';
import { displayName, lifeSpan } from '../lib/i18n';
import { useLang } from '../lib/LangContext';
import { AI_PROVIDERS, type AiProvider } from '../lib/aiKeys';
import { formatAbuseError, inferMimeType, validateUploadFile } from '../lib/quotas';
import type { FileUploadProposalRow, TreeStorageQuotaInfo, UserApiKey } from '../lib/supabase';
import { cloudStore } from '../data/cloudStore';
import {
  analyzeFileLocally,
  applyAcceptedFileProposals,
  buildSuggestionChangeFromProposals,
  confidenceBand,
  describeCurrentFieldValue,
  overrideNewPersonProposal,
  overrideProposalAdditionMode,
  overrideProposalDocTitle,
  overrideProposalTargets,
  setProposalDecision,
  type ExtractedFileClues,
  type FileAdditionMode,
  type FileUploadProposalItem,
  type StagedUploadItem,
} from '../lib/fileProposals';
import { Icon } from './Icons';
import '../styles/ai-upload.css';

interface Props {
  data: FamilyData;
  isCloud: boolean;
  isEditor: boolean;
  initialFocusPersonId?: string;
  onOpenAiKeys?: () => void;
  onOpenAiCalls?: () => void;
  onApplyDirectly: (next: FamilyData, summary: string) => void;
  onSuggestionSubmitted?: (summary: string) => void;
}

type Step = 1 | 2 | 3;

const ACCEPTED_MIME = 'image/jpeg,image/png,image/webp,application/pdf,text/plain,.jpg,.jpeg,.png,.webp,.pdf,.txt';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function personInitials(p?: Person): string {
  if (!p) return '?';
  const a = (p.firstName || p.firstNameHe || '').trim()[0] ?? '';
  const b = (p.lastName || p.lastNameHe || '').trim()[0] ?? '';
  return (a + b).toUpperCase() || '?';
}

function mapCloudProposal(row: FileUploadProposalRow, data: FamilyData): FileUploadProposalItem {
  const payload = row.payload ?? {};
  const primaryId = row.target_person_ids?.[0];
  const field = typeof payload.field === 'string' ? payload.field : undefined;
  const currentFromTree = describeCurrentFieldValue(data, primaryId, field);
  const currentValue =
    typeof payload.currentValue === 'string' && payload.currentValue
      ? payload.currentValue
      : currentFromTree;
  const mode = payload.additionMode;
  const additionMode: FileAdditionMode | undefined =
    mode === 'document' || mode === 'portrait' || mode === 'portrait_and_doc' || mode === 'multi_doc'
      ? mode
      : row.proposal_kind === 'set_portrait'
        ? 'portrait_and_doc'
        : row.proposal_kind === 'attach_multi'
          ? 'multi_doc'
          : row.proposal_kind === 'attach_document'
            ? 'document'
            : undefined;
  const rel = payload.relation;
  const relation: RelativeKind | undefined =
    rel === 'parent' || rel === 'partner' || rel === 'child' || rel === 'sibling' ? rel : undefined;

  return {
    id: row.id,
    fileId: row.file_id,
    proposalKind: row.proposal_kind,
    targetPersonIds: row.target_person_ids ?? [],
    confidenceScore: row.confidence_score ?? 60,
    title: row.title,
    reasoning: row.reasoning,
    decision: row.decision,
    additionMode,
    docTitle: typeof payload.docTitle === 'string' ? payload.docTitle : undefined,
    field,
    currentValue,
    proposedValue:
      typeof payload.proposedValue === 'string' ||
      (payload.proposedValue && typeof payload.proposedValue === 'object')
        ? (payload.proposedValue as string | { label: string; value: string })
        : undefined,
    anchorPersonId: typeof payload.anchorPersonId === 'string' ? payload.anchorPersonId : primaryId,
    relation,
    newPerson:
      payload.newPerson && typeof payload.newPerson === 'object'
        ? (payload.newPerson as Partial<Person>)
        : undefined,
  };
}

export function AiFileUploadView({
  data,
  isCloud,
  isEditor,
  initialFocusPersonId,
  onOpenAiKeys,
  onOpenAiCalls,
  onApplyDirectly,
  onSuggestionSubmitted,
}: Props) {
  const { lang, t } = useLang();
  const [step, setStep] = useState<Step>(1);
  const [dragging, setDragging] = useState(false);
  const [keys, setKeys] = useState<UserApiKey[]>([]);
  const [provider, setProvider] = useState<AiProvider | 'local'>(isCloud ? 'gemini' : 'local');
  const [focusPersonId, setFocusPersonId] = useState<string>(initialFocusPersonId ?? '');
  const [contextNote, setContextNote] = useState('');
  const [quotaInfo, setQuotaInfo] = useState<TreeStorageQuotaInfo | null>(null);

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [stagedFiles, setStagedFiles] = useState<StagedUploadItem[]>([]);
  const [proposals, setProposals] = useState<FileUploadProposalItem[]>([]);
  const [activeFileIdx, setActiveFileIdx] = useState(0);
  const [textPreviews, setTextPreviews] = useState<Record<string, string>>({});

  const [pickerOpenId, setPickerOpenId] = useState<string | null>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [resultBanner, setResultBanner] = useState('');
  const [undoSnapshot, setUndoSnapshot] = useState<FamilyData | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const objectUrlsRef = useRef<string[]>([]);

  // Sync branch focus when launched from a person's Docs tab
  useEffect(() => {
    if (initialFocusPersonId) setFocusPersonId(initialFocusPersonId);
  }, [initialFocusPersonId]);

  // Load connected BYOK keys in cloud mode
  useEffect(() => {
    if (!isCloud) {
      setProvider('local');
      return;
    }
    let cancelled = false;
    cloudStore.listUserApiKeys().then((list) => {
      if (cancelled) return;
      setKeys(list);
      const def = list.find((k) => k.use_by_default) ?? list[0];
      if (def) setProvider(def.provider);
    });
    return () => { cancelled = true; };
  }, [isCloud]);

  // Cleanup local object URLs on unmount
  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  const sortedPeople = useMemo(
    () =>
      Object.values(data.people).sort((a, b) =>
        displayName(a, lang).localeCompare(displayName(b, lang)),
      ),
    [data.people, lang],
  );

  const addFiles = (list: FileList | null) => {
    if (!list?.length) return;
    setError('');
    setResultBanner('');
    const errs: string[] = [];
    const added: StagedUploadItem[] = [];

    for (const file of Array.from(list)) {
      const check = validateUploadFile(file);
      if (!check.ok) {
        errs.push(`${formatAbuseError(new Error(check.code), t)} (${file.name})`);
        continue;
      }
      const id = newId('UF');
      const mimeType = check.mimeType || inferMimeType(file.name, file.type);
      const previewUrl = URL.createObjectURL(file);
      objectUrlsRef.current.push(previewUrl);

      if (mimeType === 'text/plain') {
        file.text().then((txt) => {
          setTextPreviews((cur) => ({ ...cur, [id]: txt.slice(0, 8000) }));
        }).catch(() => undefined);
      }

      added.push({
        id,
        fileName: file.name,
        mimeType,
        sizeBytes: file.size,
        status: 'staged',
        progressPct: 0,
        previewUrl,
        localFile: file,
      });
    }

    if (errs.length) setError(errs.join(' · '));
    if (added.length) setStagedFiles((cur) => [...cur, ...added]);
  };

  const removeQueuedFile = (id: string) => {
    setStagedFiles((cur) => cur.filter((f) => f.id !== id));
  };

  const startAnalysis = async () => {
    if (stagedFiles.length === 0) return;
    setBusy(true);
    setError('');
    setResultBanner('');
    setUndoSnapshot(null);
    setStep(2);

    try {
      if (isCloud && provider !== 'local') {
        const sess = await cloudStore.createFileUploadSession({
          provider,
          focusPersonId: focusPersonId || null,
          contextNote: contextNote.trim() || null,
        });
        setSessionId(sess.id);

        const uploadedIds: string[] = [];
        const localPreviewsByRemoteId: Record<string, { previewUrl?: string; localFile?: File; text?: string }> = {};

        for (let i = 0; i < stagedFiles.length; i++) {
          const item = stagedFiles[i];
          if (!item.localFile) continue;
          setStagedFiles((cur) =>
            cur.map((f) => (f.id === item.id ? { ...f, status: 'analyzing', progressPct: 25 } : f)),
          );
          const { row, quota } = await cloudStore.stageUploadFile(sess.id, item.localFile);
          setQuotaInfo(quota);
          uploadedIds.push(row.id);
          localPreviewsByRemoteId[row.id] = {
            previewUrl: item.previewUrl,
            localFile: item.localFile,
            text: textPreviews[item.id],
          };
          setStagedFiles((cur) =>
            cur.map((f) =>
              f.id === item.id
                ? { ...f, id: row.id, storagePath: row.storage_path, progressPct: 55 }
                : f,
            ),
          );
          if (textPreviews[item.id]) {
            setTextPreviews((cur) => ({ ...cur, [row.id]: cur[item.id] }));
          }
        }

        await cloudStore.analyzeUploadSession(sess.id, { fileIds: uploadedIds, uiLang: lang });
        const loaded = await cloudStore.loadUploadSession(sess.id);

        const mappedFiles: StagedUploadItem[] = loaded.files.map((rf) => ({
          id: rf.id,
          fileName: rf.file_name,
          mimeType: rf.mime_type,
          sizeBytes: rf.size_bytes,
          status: rf.status,
          progressPct: rf.progress_pct,
          previewUrl: rf.signedUrl || localPreviewsByRemoteId[rf.id]?.previewUrl,
          storagePath: rf.storage_path,
          committedUrl: rf.committed_public_url ?? undefined,
          extractedClues: rf.extracted_clues as unknown as ExtractedFileClues,
          errorMessage: rf.error_message ?? undefined,
          localFile: localPreviewsByRemoteId[rf.id]?.localFile,
        }));

        const mappedProps = loaded.proposals.map((p) => mapCloudProposal(p, data));
        setStagedFiles(mappedFiles);
        setProposals(mappedProps);
        setActiveFileIdx(0);
      } else {
        // Local / Demo Smart Analyzer (zero server dependency, deterministic clues)
        const nextFiles: StagedUploadItem[] = [];
        const allProposals: FileUploadProposalItem[] = [];

        for (const item of stagedFiles) {
          setStagedFiles((cur) =>
            cur.map((f) => (f.id === item.id ? { ...f, status: 'analyzing', progressPct: 45 } : f)),
          );
          const textContent =
            textPreviews[item.id] ??
            (item.mimeType === 'text/plain' && item.localFile ? await item.localFile.text() : undefined);

          const { clues, proposals: drafted } = analyzeFileLocally(
            {
              id: item.id,
              fileName: item.fileName,
              mimeType: item.mimeType,
              textContent,
            },
            data,
            { focusPersonId: focusPersonId || null, contextNote },
          );

          nextFiles.push({
            ...item,
            status: 'ready',
            progressPct: 100,
            extractedClues: clues,
          });
          allProposals.push(...drafted);
        }

        setStagedFiles(nextFiles);
        setProposals(allProposals);
        setActiveFileIdx(0);
      }
    } catch (e) {
      setError(formatAbuseError(e, t));
    } finally {
      setBusy(false);
    }
  };

  const handleDiscardAll = async () => {
    setBusy(true);
    setError('');
    try {
      if (isCloud && sessionId) {
        await cloudStore.discardFileUploadSession(sessionId);
      }
      setSessionId(null);
      setStagedFiles([]);
      setProposals([]);
      setStep(1);
      setResultBanner(t('uploadDiscardedBanner'));
    } catch (e) {
      setError(formatAbuseError(e, t));
    } finally {
      setBusy(false);
    }
  };

  const acceptedProposals = useMemo(
    () => proposals.filter((p) => p.decision === 'accepted'),
    [proposals],
  );

  const handleConfirmSelected = async () => {
    if (acceptedProposals.length === 0) return;
    setBusy(true);
    setError('');
    setResultBanner('');

    try {
      // Collect files that need permanent storage URLs (ONLY files referenced by accepted attachment proposals)
      const neededFiles = new Map<string, { targetPersonId: string; kind: 'photo' | 'doc' }>();
      for (const p of acceptedProposals) {
        if (
          p.proposalKind === 'attach_document' ||
          p.proposalKind === 'set_portrait' ||
          p.proposalKind === 'attach_multi'
        ) {
          if (!neededFiles.has(p.fileId)) {
            neededFiles.set(p.fileId, {
              targetPersonId: p.targetPersonIds[0] || 'shared',
              kind: p.additionMode === 'portrait' ? 'photo' : 'doc',
            });
          }
        }
      }

      const fileAssets: Record<string, { url: string; name: string; mimeType: string }> = {};

      if (isCloud && sessionId && neededFiles.size > 0) {
        const promotions = [...neededFiles.entries()].map(([file_id, meta]) => ({
          file_id,
          target_person_id: meta.targetPersonId,
          kind: meta.kind,
        }));
        const promotedUrls = await cloudStore.promoteStagedFiles(sessionId, promotions);
        for (const f of stagedFiles) {
          if (promotedUrls[f.id]) {
            fileAssets[f.id] = { url: promotedUrls[f.id], name: f.fileName, mimeType: f.mimeType };
          }
        }
      } else {
        // Local mode: encode accepted files as data URLs only upon explicit confirmation
        for (const [fid] of neededFiles) {
          const item = stagedFiles.find((f) => f.id === fid);
          if (!item) continue;
          let url = item.committedUrl ?? item.previewUrl ?? '';
          if (item.localFile) {
            url = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result));
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(item.localFile!);
            });
          }
          fileAssets[fid] = { url, name: item.fileName, mimeType: item.mimeType };
        }
      }

      if (isEditor) {
        const result = applyAcceptedFileProposals(data, proposals, fileAssets);
        if (result.appliedIds.length > 0) {
          setUndoSnapshot(data);
          onApplyDirectly(result.next, result.summary);
          if (isCloud && sessionId) {
            await cloudStore.markFileProposalsApplied(sessionId, result.appliedIds);
          }
          setProposals((cur) =>
            cur.map((p) => (result.appliedIds.includes(p.id) ? { ...p, decision: 'applied' } : p)),
          );
          setResultBanner(t('uploadAppliedBanner', { n: String(result.appliedIds.length) }));
        }
      } else {
        const { change, appliedIds, summary } = buildSuggestionChangeFromProposals(data, proposals, fileAssets);
        if (appliedIds.length > 0) {
          if (isCloud && sessionId) {
            await cloudStore.submitFileProposalsAsSuggestion(sessionId, appliedIds, summary, change);
          } else if (isCloud) {
            await cloudStore.suggest(change, summary);
          }
          setProposals((cur) =>
            cur.map((p) => (appliedIds.includes(p.id) ? { ...p, decision: 'submitted' } : p)),
          );
          onSuggestionSubmitted?.(summary);
          setResultBanner(t('uploadSubmittedBanner', { n: String(appliedIds.length) }));
        }
      }
    } catch (e) {
      setError(formatAbuseError(e, t));
    } finally {
      setBusy(false);
    }
  };

  const handleUndo = () => {
    if (!undoSnapshot) return;
    onApplyDirectly(undoSnapshot, 'Undo AI file upload proposals');
    setUndoSnapshot(null);
    setResultBanner(t('uploadUndoneBanner'));
  };

  const resetForMore = () => {
    setSessionId(null);
    setStagedFiles([]);
    setProposals([]);
    setActiveFileIdx(0);
    setResultBanner('');
    setError('');
    setUndoSnapshot(null);
    setStep(1);
  };

  const activeFile = stagedFiles[activeFileIdx];
  const activeProposals = activeFile
    ? proposals.filter((p) => p.fileId === activeFile.id)
    : [];
  const canOpenReview = stagedFiles.some((f) => f.status === 'ready' || f.status === 'committed');
  const needsKeyInCloud = isCloud && keys.length === 0;

  return (
    <div className="ai-upload-view">
      <div className="ai-upload-shell">
        {/* Flow Stepper + Propose-Only Banner */}
        <div className="ai-upload-stepper">
          <div className="ai-step-tabs" role="tablist" aria-label={t('uploadTitle')}>
            <button
              type="button"
              role="tab"
              aria-selected={step === 1}
              className={`ai-step-tab${step === 1 ? ' active' : ''}`}
              onClick={() => setStep(1)}
            >
              {t('uploadStep1')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={step === 2}
              disabled={stagedFiles.length === 0}
              className={`ai-step-tab${step === 2 ? ' active' : ''}`}
              onClick={() => setStep(2)}
            >
              {t('uploadStep2')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={step === 3}
              disabled={!canOpenReview}
              className={`ai-step-tab${step === 3 ? ' active' : ''}`}
              onClick={() => setStep(3)}
            >
              {t('uploadStep3')}
            </button>
          </div>
          <div className="ai-propose-banner">
            <Icon name="sparkle" size={16} />
            <span>{t('uploadProposeOnly')}</span>
            {onOpenAiCalls && (
              <button
                type="button"
                className="btn ghost small"
                style={{ marginInlineStart: 'auto' }}
                onClick={onOpenAiCalls}
              >
                {t('aiCallsViewLogLink')}
              </button>
            )}
          </div>
        </div>

        {error && <p className="error" role="alert">{error}</p>}

        {resultBanner && (
          <div className="ai-result-banner" role="status">
            <span>{resultBanner}</span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {undoSnapshot && isEditor && (
                <button type="button" className="btn small" onClick={handleUndo}>
                  {t('uploadUndoApplied')}
                </button>
              )}
              <button type="button" className="btn tonal small" onClick={resetForMore}>
                {t('uploadMoreFiles')}
              </button>
            </div>
          </div>
        )}

        {/* STEP 1: UPLOAD & CONFIGURE */}
        {step === 1 && (
          <div className="ai-grid-upload">
            <section className="ai-card">
              <h2>{t('uploadTitle')}</h2>
              <p className="muted small" style={{ margin: 0 }}>{t('uploadSubtitle')}</p>

              <div
                className={`ai-dropzone${dragging ? ' dragging' : ''}`}
                onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  addFiles(e.dataTransfer.files);
                }}
              >
                <div className="ai-drop-icon">
                  <Icon name="upload" size={24} />
                </div>
                <strong>{t('uploadDropTitle')}</strong>
                <span className="muted small">{t('uploadDropHint')}</span>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ACCEPTED_MIME}
                  multiple
                  hidden
                  onChange={(e) => {
                    addFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  className="btn tonal small"
                  onClick={() => fileInputRef.current?.click()}
                >
                  {t('uploadBrowseFiles')}
                </button>
              </div>

              {stagedFiles.length > 0 && (
                <div className="ai-file-list">
                  {stagedFiles.map((f) => (
                    <div key={f.id} className="ai-file-row">
                      <div
                        className={`ai-file-thumb${
                          f.mimeType === 'application/pdf'
                            ? ' pdf'
                            : f.mimeType === 'text/plain'
                              ? ' txt'
                              : ''
                        }`}
                      >
                        {f.mimeType.startsWith('image/') && f.previewUrl ? (
                          <img src={f.previewUrl} alt="" />
                        ) : f.mimeType === 'application/pdf' ? (
                          'PDF'
                        ) : (
                          'TXT'
                        )}
                      </div>
                      <div className="ai-file-meta">
                        <div className="ai-file-name" dir="ltr">{f.fileName}</div>
                        <div className="muted small">
                          {formatBytes(f.sizeBytes)} · {t('uploadReadyStatus')}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={t('delete')}
                        onClick={() => removeQueuedFile(f.id)}
                      >
                        <Icon name="close" size={18} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="ai-card">
              <h3>{t('uploadSettingsTitle')}</h3>

              <div className="ai-field">
                <label htmlFor="ai-upload-provider">{t('uploadAiKeyLabel')}</label>
                {needsKeyInCloud ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <span className="muted small">{t('researchNoKeys')}</span>
                    {onOpenAiKeys && (
                      <button type="button" className="btn tonal small" onClick={onOpenAiKeys}>
                        {t('aiKeysTitle')}
                      </button>
                    )}
                  </div>
                ) : (
                  <select
                    id="ai-upload-provider"
                    value={provider}
                    onChange={(e) => setProvider(e.target.value as AiProvider | 'local')}
                  >
                    {isCloud ? (
                      AI_PROVIDERS.filter((p) => keys.some((k) => k.provider === p.id)).map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))
                    ) : (
                      <option value="local">{t('uploadLocalAnalyzer')}</option>
                    )}
                  </select>
                )}
              </div>

              <div className="ai-field">
                <label htmlFor="ai-upload-branch">{t('uploadBranchFocus')}</label>
                <select
                  id="ai-upload-branch"
                  value={focusPersonId}
                  onChange={(e) => setFocusPersonId(e.target.value)}
                >
                  <option value="">{t('uploadWholeTree')}</option>
                  {sortedPeople.map((p) => (
                    <option key={p.id} value={p.id}>
                      {displayName(p, lang)} {lifeSpan(p, lang) ? `(${lifeSpan(p, lang)})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div className="ai-field">
                <label htmlFor="ai-upload-context">{t('uploadContextLabel')}</label>
                <textarea
                  id="ai-upload-context"
                  rows={3}
                  value={contextNote}
                  maxLength={1000}
                  onChange={(e) => setContextNote(e.target.value)}
                  placeholder={t('uploadContextPlaceholder')}
                />
              </div>

              <div className="ai-privacy-notice">{t('uploadPrivacyNotice')}</div>

              {quotaInfo && (
                <div className="muted small" style={{ marginBottom: 10 }}>
                  {t('uploadQuotaUsage', {
                    used: formatBytes(quotaInfo.used_bytes),
                    max: formatBytes(quotaInfo.max_bytes),
                  })}
                </div>
              )}

              <button
                type="button"
                className="btn primary block"
                disabled={busy || stagedFiles.length === 0 || needsKeyInCloud}
                onClick={startAnalysis}
              >
                {stagedFiles.length === 1
                  ? t('uploadAnalyzeBtnOne')
                  : t('uploadAnalyzeBtn', { n: String(stagedFiles.length) })}
              </button>
            </section>
          </div>
        )}

        {/* STEP 2: AI ANALYZING */}
        {step === 2 && (
          <section className="ai-card">
            <h2>{t('uploadAnalyzingTitle')}</h2>
            <p className="muted small" style={{ margin: 0 }}>{t('uploadAnalyzingSub')}</p>

            <div className="ai-file-list">
              {stagedFiles.map((f, idx) => {
                const count = proposals.filter((p) => p.fileId === f.id).length;
                return (
                  <div key={f.id} className="ai-file-row">
                    <div
                      className={`ai-file-thumb${
                        f.mimeType === 'application/pdf'
                          ? ' pdf'
                          : f.mimeType === 'text/plain'
                            ? ' txt'
                            : ''
                      }`}
                    >
                      {f.mimeType.startsWith('image/') && f.previewUrl ? (
                        <img src={f.previewUrl} alt="" />
                      ) : f.mimeType === 'application/pdf' ? (
                        'PDF'
                      ) : (
                        'TXT'
                      )}
                    </div>
                    <div className="ai-file-meta">
                      <div className="ai-file-name">
                        {f.fileName} —{' '}
                        {f.status === 'ready' || f.status === 'committed'
                          ? t('uploadDoneProposals', { n: String(count) })
                          : f.status === 'failed'
                            ? f.errorMessage || 'Error'
                            : t('uploadWorkingStatus')}
                      </div>
                      {f.extractedClues?.summary && (
                        <div className="muted small">{f.extractedClues.summary}</div>
                      )}
                      <div className="ai-progress-track">
                        <div className="ai-progress-fill" style={{ width: `${f.progressPct}%` }} />
                      </div>
                    </div>
                    {(f.status === 'ready' || f.status === 'committed') && (
                      <button
                        type="button"
                        className="btn tonal small"
                        onClick={() => {
                          setActiveFileIdx(idx);
                          setStep(3);
                        }}
                      >
                        {t('review')}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="ai-decision-footer">
              <button type="button" className="btn ghost danger" disabled={busy} onClick={handleDiscardAll}>
                {t('uploadCancelDiscard')}
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy || !canOpenReview}
                onClick={() => setStep(3)}
              >
                {t('uploadOpenReview', { n: String(proposals.length) })}
              </button>
            </div>
          </section>
        )}

        {/* STEP 3: REVIEW & DECIDE */}
        {step === 3 && activeFile && (
          <>
            <div className="ai-file-tabs" role="tablist">
              {stagedFiles.map((f, idx) => {
                const count = proposals.filter((p) => p.fileId === f.id).length;
                return (
                  <button
                    key={f.id}
                    type="button"
                    role="tab"
                    aria-selected={idx === activeFileIdx}
                    className={`ai-file-tab${idx === activeFileIdx ? ' active' : ''}`}
                    onClick={() => setActiveFileIdx(idx)}
                  >
                    <span dir="ltr">{f.fileName}</span>
                    <span className="ai-count-pill">{count}</span>
                  </button>
                );
              })}
            </div>

            <div className="ai-split-review">
              {/* Left Pane: Preview + Extracted Clues */}
              <section className="ai-card">
                <h3>{t('uploadPreviewTitle', { name: activeFile.fileName })}</h3>
                <div className="ai-preview-stage">
                  {activeFile.mimeType.startsWith('image/') && activeFile.previewUrl ? (
                    <img src={activeFile.previewUrl} alt={activeFile.fileName} />
                  ) : activeFile.mimeType === 'application/pdf' && activeFile.previewUrl ? (
                    <iframe src={activeFile.previewUrl} title={activeFile.fileName} />
                  ) : (
                    <pre className="ai-preview-text">
                      {textPreviews[activeFile.id] || activeFile.extractedClues?.ocrExcerpt || activeFile.fileName}
                    </pre>
                  )}
                </div>

                {activeFile.extractedClues && (
                  <div className="ai-why-box">
                    <strong>{t('uploadExtractedClues')}:</strong>{' '}
                    {activeFile.extractedClues.ocrExcerpt || activeFile.extractedClues.summary}
                    <div className="ai-clue-chips">
                      {activeFile.extractedClues.names.map((n) => (
                        <span key={`n-${n}`} className="ai-clue-chip">{n}</span>
                      ))}
                      {activeFile.extractedClues.dates.map((d) => (
                        <span key={`d-${d}`} className="ai-clue-chip">{d}</span>
                      ))}
                      {activeFile.extractedClues.places.map((pl) => (
                        <span key={`p-${pl}`} className="ai-clue-chip">{pl}</span>
                      ))}
                    </div>
                  </div>
                )}

                <div className="muted small">{t('uploadStagingReminder')}</div>
              </section>

              {/* Right Pane: Interactive Proposal Cards + Sticky Footer */}
              <div>
                <div className="ai-proposal-stack">
                  {activeProposals.length === 0 && (
                    <div className="ai-card muted small">{t('uploadNoProposalsForFile')}</div>
                  )}

                  {activeProposals.map((prop) => {
                    const band = confidenceBand(prop.confidenceScore);
                    const confLabel =
                      band === 'high'
                        ? t('uploadConfHigh', { n: String(prop.confidenceScore) })
                        : band === 'medium'
                          ? t('uploadConfMed', { n: String(prop.confidenceScore) })
                          : t('uploadConfLow', { n: String(prop.confidenceScore) });
                    const isFileAttachment =
                      prop.proposalKind === 'attach_document' ||
                      prop.proposalKind === 'set_portrait' ||
                      prop.proposalKind === 'attach_multi';
                    const isMulti = prop.additionMode === 'multi_doc';
                    const primaryTarget = prop.targetPersonIds[0]
                      ? data.people[prop.targetPersonIds[0]]
                      : undefined;
                    const pickerOpen = pickerOpenId === prop.id;
                    const filteredPeople = pickerQuery.trim()
                      ? sortedPeople.filter((p) =>
                          displayName(p, lang).toLowerCase().includes(pickerQuery.trim().toLowerCase()),
                        )
                      : sortedPeople;

                    return (
                      <article
                        key={prop.id}
                        className={`ai-proposal-card${
                          prop.decision === 'accepted' || prop.decision === 'applied' || prop.decision === 'submitted'
                            ? ' accepted'
                            : prop.decision === 'skipped'
                              ? ' skipped'
                              : ''
                        }`}
                      >
                        <div className="ai-prop-head">
                          <strong>{prop.title}</strong>
                          <span className={`ai-conf-badge ai-conf-${band}`}>{confLabel}</span>
                        </div>

                        {/* Target person chips */}
                        <div className="ai-person-chips">
                          {prop.targetPersonIds.map((pid) => {
                            const pe = data.people[pid];
                            const sexClass = pe?.sex === 'F' ? 'f' : pe?.sex === 'M' ? 'm' : 'u';
                            return (
                              <span key={pid} className="ai-person-chip">
                                <span className={`ai-av-dot ${sexClass}`}>{personInitials(pe)}</span>
                                {pe ? displayName(pe, lang) : pid}
                              </span>
                            );
                          })}
                          <button
                            type="button"
                            className="btn ghost small"
                            onClick={() => {
                              setPickerOpenId(pickerOpen ? null : prop.id);
                              setPickerQuery('');
                            }}
                          >
                            <Icon name="pencil" size={14} /> {t('uploadAssignPerson')}
                          </button>
                        </div>

                        {/* Searchable Tree Picker (Override target person(s) or switch to New Person) */}
                        {pickerOpen && (
                          <div className="ai-picker-box">
                            <input
                              type="search"
                              value={pickerQuery}
                              onChange={(e) => setPickerQuery(e.target.value)}
                              placeholder={t('uploadSearchPerson')}
                              aria-label={t('uploadSearchPerson')}
                            />
                            <div className="ai-picker-list">
                              {filteredPeople.slice(0, 40).map((pe) => {
                                const selected = prop.targetPersonIds.includes(pe.id);
                                return (
                                  <button
                                    key={pe.id}
                                    type="button"
                                    className={`ai-picker-item${selected ? ' selected' : ''}`}
                                    onClick={() => {
                                      if (isMulti) {
                                        const nextIds = selected
                                          ? prop.targetPersonIds.filter((x) => x !== pe.id)
                                          : [...prop.targetPersonIds, pe.id];
                                        setProposals((cur) => overrideProposalTargets(cur, prop.id, nextIds));
                                      } else {
                                        setProposals((cur) => overrideProposalTargets(cur, prop.id, [pe.id]));
                                        setPickerOpenId(null);
                                      }
                                    }}
                                  >
                                    <span>{displayName(pe, lang)}</span>
                                    <span className="muted small">{lifeSpan(pe, lang)}</span>
                                  </button>
                                );
                              })}
                              {prop.proposalKind !== 'new_person' && (
                                <button
                                  type="button"
                                  className="ai-picker-item"
                                  onClick={() => {
                                    const anchorId = prop.targetPersonIds[0] || sortedPeople[0]?.id;
                                    setProposals((cur) =>
                                      cur.map((item) =>
                                        item.id === prop.id
                                          ? {
                                              ...item,
                                              proposalKind: 'new_person',
                                              anchorPersonId: anchorId,
                                              relation: 'child',
                                              newPerson: { firstName: '', lastName: '', sex: 'U', deceased: true },
                                            }
                                          : item,
                                      ),
                                    );
                                    setPickerOpenId(null);
                                  }}
                                >
                                  <span>+ {t('uploadSwitchNewPerson')}</span>
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        {/* File attachment controls: How to add + Editable document title + Portrait compare */}
                        {isFileAttachment && (
                          <>
                            <div className="ai-control-grid">
                              <div className="ai-field" style={{ margin: 0 }}>
                                <label>{t('uploadHowToAdd')}</label>
                                <select
                                  value={prop.additionMode ?? 'document'}
                                  onChange={(e) =>
                                    setProposals((cur) =>
                                      overrideProposalAdditionMode(
                                        cur,
                                        prop.id,
                                        e.target.value as FileAdditionMode,
                                      ),
                                    )
                                  }
                                >
                                  <option value="document">{t('uploadModeDoc')}</option>
                                  {activeFile.mimeType.startsWith('image/') && (
                                    <option value="portrait">{t('uploadModePortrait')}</option>
                                  )}
                                  {activeFile.mimeType.startsWith('image/') && (
                                    <option value="portrait_and_doc">{t('uploadModePortraitDoc')}</option>
                                  )}
                                  <option value="multi_doc">{t('uploadModeMulti')}</option>
                                </select>
                              </div>
                              <div className="ai-field" style={{ margin: 0 }}>
                                <label>{t('uploadDocTitle')}</label>
                                <input
                                  type="text"
                                  value={prop.docTitle ?? ''}
                                  onChange={(e) =>
                                    setProposals((cur) =>
                                      overrideProposalDocTitle(cur, prop.id, e.target.value),
                                    )
                                  }
                                />
                              </div>
                            </div>

                            {(prop.additionMode === 'portrait' || prop.additionMode === 'portrait_and_doc') &&
                              primaryTarget && (
                                <div className="ai-portrait-compare">
                                  <div>
                                    <div className="muted small">{t('uploadPortraitCurrent')}</div>
                                    {primaryTarget.photo ? (
                                      <img className="ai-portrait-thumb" src={primaryTarget.photo} alt="" />
                                    ) : (
                                      <div className="ai-portrait-thumb">{personInitials(primaryTarget)}</div>
                                    )}
                                  </div>
                                  <span aria-hidden="true">→</span>
                                  <div>
                                    <div className="muted small">{t('uploadPortraitProposed')}</div>
                                    {activeFile.previewUrl && (
                                      <img className="ai-portrait-thumb" src={activeFile.previewUrl} alt="" />
                                    )}
                                  </div>
                                </div>
                              )}
                          </>
                        )}

                        {/* Field update diff box */}
                        {prop.proposalKind === 'field_update' && (
                          <div className="ai-diff-box">
                            <div className="ai-diff-old">
                              {t('uploadCurrentVal')}: {prop.currentValue || t('uploadEmptyVal')}
                            </div>
                            <div className="ai-diff-new">
                              {t('uploadProposedVal')}:{' '}
                              {typeof prop.proposedValue === 'object' && prop.proposedValue
                                ? `${prop.proposedValue.label}: ${prop.proposedValue.value}`
                                : String(prop.proposedValue ?? '')}
                            </div>
                          </div>
                        )}

                        {/* New person editable draft */}
                        {prop.proposalKind === 'new_person' && (
                          <div className="ai-control-grid">
                            <div className="ai-field" style={{ margin: 0 }}>
                              <label>{t('nmFirst')}</label>
                              <input
                                type="text"
                                value={prop.newPerson?.firstName ?? ''}
                                onChange={(e) =>
                                  setProposals((cur) =>
                                    overrideNewPersonProposal(cur, prop.id, { firstName: e.target.value }),
                                  )
                                }
                              />
                            </div>
                            <div className="ai-field" style={{ margin: 0 }}>
                              <label>{t('nmLast')}</label>
                              <input
                                type="text"
                                value={prop.newPerson?.lastName ?? ''}
                                onChange={(e) =>
                                  setProposals((cur) =>
                                    overrideNewPersonProposal(cur, prop.id, { lastName: e.target.value }),
                                  )
                                }
                              />
                            </div>
                            <div className="ai-field" style={{ margin: 0 }}>
                              <label>{t('uploadRelationLabel')}</label>
                              <select
                                value={prop.relation ?? 'child'}
                                onChange={(e) =>
                                  setProposals((cur) =>
                                    overrideNewPersonProposal(cur, prop.id, {
                                      relation: e.target.value as RelativeKind,
                                    }),
                                  )
                                }
                              >
                                <option value="parent">{t('addParent')}</option>
                                <option value="partner">{t('addPartner')}</option>
                                <option value="child">{t('addChild')}</option>
                                <option value="sibling">{t('addSibling')}</option>
                              </select>
                            </div>
                            <div className="ai-field" style={{ margin: 0 }}>
                              <label>{t('uploadAnchorLabel')}</label>
                              <select
                                value={prop.anchorPersonId ?? prop.targetPersonIds[0] ?? ''}
                                onChange={(e) =>
                                  setProposals((cur) =>
                                    overrideNewPersonProposal(cur, prop.id, {
                                      anchorPersonId: e.target.value,
                                    }),
                                  )
                                }
                              >
                                {sortedPeople.map((pe) => (
                                  <option key={pe.id} value={pe.id}>
                                    {displayName(pe, lang)}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        )}

                        {prop.reasoning && (
                          <div className="ai-why-box">
                            <strong>{t('uploadWhyTitle')}</strong> {prop.reasoning}
                          </div>
                        )}

                        <div className="ai-prop-actions">
                          <span className="muted small">
                            {prop.decision === 'accepted' || prop.decision === 'applied' || prop.decision === 'submitted'
                              ? t('uploadStatusAccepted')
                              : prop.decision === 'skipped'
                                ? t('uploadStatusSkipped')
                                : t('uploadStatusPending')}
                          </span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button
                              type="button"
                              className={`btn small ${prop.decision === 'skipped' ? 'danger' : 'ghost'}`}
                              disabled={busy || prop.decision === 'applied' || prop.decision === 'submitted'}
                              onClick={() =>
                                setProposals((cur) => setProposalDecision(cur, prop.id, 'skipped'))
                              }
                            >
                              {t('uploadSkip')}
                            </button>
                            <button
                              type="button"
                              className={`btn small ${prop.decision === 'accepted' ? 'primary' : 'tonal'}`}
                              disabled={busy || prop.decision === 'applied' || prop.decision === 'submitted'}
                              onClick={() =>
                                setProposals((cur) => setProposalDecision(cur, prop.id, 'accepted'))
                              }
                            >
                              {prop.decision === 'accepted' ? t('uploadAccepted') : t('uploadAccept')}
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>

                {/* Sticky Decision Footer (Zero FABs) */}
                <div className="ai-decision-footer">
                  <div>
                    <strong>
                      {t('uploadSelectedCount', {
                        n: String(acceptedProposals.length),
                        files: String(stagedFiles.length),
                      })}
                    </strong>
                    <div className="muted small">
                      {isEditor ? t('uploadModeEditor') : t('uploadModeMember')}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn ghost danger"
                      disabled={busy}
                      onClick={handleDiscardAll}
                    >
                      {t('uploadDiscardAll')}
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={busy || acceptedProposals.length === 0}
                      onClick={handleConfirmSelected}
                    >
                      {isEditor
                        ? t('uploadApplySelected', { n: String(acceptedProposals.length) })
                        : t('uploadSubmitSuggestions', { n: String(acceptedProposals.length) })}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
