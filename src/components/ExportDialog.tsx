import { useMemo, useState } from 'react';
import type { DecisionRecord, FamilyData, Finding } from '../types';
import type { FamilyGraph } from '../lib/graph';
import { buildExport, scopeIds, type ExportOptions, type ExportScope } from '../lib/exporter';
import { buildFullBackupZip, inspectBackupZip, type BackupPreview } from '../lib/backup';
import { displayName } from '../lib/i18n';
import { useLang } from '../lib/LangContext';
import { prefs } from '../lib/prefs';

interface Props {
  graph: FamilyGraph;
  viewerId: string;
  /** the person open in the tree, for "this person and their descendants" */
  currentId?: string;
  /** admins: research findings, so approved ones can go into the export */
  findings: Finding[];
  decisions: Record<string, DecisionRecord>;
  treeName?: string;
  /** Editors and owners can restore a full backup ZIP into the active tree */
  onRestore?: (preview: BackupPreview, onProgress: (done: number, total: number) => void) => Promise<void>;
  onClose: () => void;
}

/** "Backup & export": one-click Full Backup ZIP + Restore by unique person ID, plus custom scoped exports. */
export function ExportDialog({ graph, viewerId, currentId, findings, decisions, treeName, onRestore, onClose }: Props) {
  const { lang, t } = useLang();
  const [tab, setTab] = useState<'backup' | 'custom'>('backup');
  const hasMe = Boolean(graph.get(viewerId));
  const from = currentId && graph.get(currentId) ? currentId : undefined;
  const [opts, setOpts] = useState<ExportOptions>({
    scope: 'all', fromId: from, diagram: 'full', photos: true, docs: true, research: false, index: true, gedcom: false, living: false,
  });
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [done, setDone] = useState('');
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const set = (patch: Partial<ExportOptions>) => setOpts((o) => ({ ...o, ...patch }));
  const counts = useMemo(() => ({
    all: Object.keys(graph.people).length,
    mine: hasMe ? scopeIds(graph, 'mine', viewerId).size : 0,
    from: from ? scopeIds(graph, 'from', viewerId, from).size : 0,
  }), [graph, viewerId, from, hasMe]);
  const approved = findings.some((f) => decisions[f.id]?.d === 'approved');

  const downloadBlob = (blob: Blob, fileName: string) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  };

  const runFullBackup = async () => {
    setBusy(true);
    setDone('');
    try {
      const data: FamilyData = { people: graph.people, unions: graph.unions };
      const res = await buildFullBackupZip(
        { data, treeName: treeName || t('appTitle'), findings, decisions },
        (n, total) => setProgress(t('exportFiles', { done: String(n), total: String(total) })),
      );
      downloadBlob(res.blob, res.fileName);
      prefs.set('lastBackupAt', new Date().toISOString());
      setDone(
        t('fullBackupDone', {
          name: res.fileName,
          people: String(res.stats.people),
          photos: String(res.stats.photos),
          docs: String(res.stats.docs),
        }),
      );
    } catch (e) {
      setDone(`${t('saveFailed')}: ${e instanceof Error ? e.message : e}`);
    }
    setProgress('');
    setBusy(false);
  };

  const handleSelectBackupFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setDone('');
    setPreview(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const inspected = await inspectBackupZip(bytes);
      setPreview(inspected);
    } catch (e) {
      setDone(`${t('saveFailed')}: ${e instanceof Error ? e.message : e}`);
    }
    setBusy(false);
  };

  const runRestore = async () => {
    if (!preview || !preview.valid || !onRestore) return;
    setBusy(true);
    setDone('');
    try {
      await onRestore(preview, (n, total) => setProgress(t('exportFiles', { done: String(n), total: String(total) })));
      setPreview(null);
      setDone(t('restoreDone'));
    } catch (e) {
      setDone(`${t('saveFailed')}: ${e instanceof Error ? e.message : e}`);
    }
    setProgress('');
    setBusy(false);
  };

  const runCustomExport = async () => {
    setBusy(true);
    setDone('');
    try {
      const { blob, failed, fileName } = await buildExport(
        opts,
        { graph, lang, t, viewerId, findings, decisions },
        (n, total) => setProgress(t('exportFiles', { done: String(n), total: String(total) })),
      );
      downloadBlob(blob, fileName);
      setDone([t('exportDone', { name: fileName }), failed ? t('exportFailedFiles', { n: String(failed) }) : ''].filter(Boolean).join(' '));
    } catch (e) {
      setDone(`${t('saveFailed')}: ${e instanceof Error ? e.message : e}`);
    }
    setProgress('');
    setBusy(false);
  };

  const check = (key: keyof ExportOptions, label: string, hint?: string, disabled?: boolean) => (
    <label className="check export-check">
      <input type="checkbox" checked={Boolean(opts[key])} disabled={disabled || busy} onChange={(e) => set({ [key]: e.target.checked })} />
      <span>{label}{hint && <small className="muted">{hint}</small>}</span>
    </label>
  );
  const scopeBtn = (s: ExportScope, label: string) => (
    <button key={s} className={`seg${opts.scope === s ? ' on' : ''}`} disabled={busy} onClick={() => set({ scope: s })}>{label}</button>
  );

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal export-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t('exportTitle')}>
        <h2>{t('exportData')}</h2>
        <div className="backup-disclaimer">{t('backupDisclaimer')}</div>

        <div className="segmented wide">
          <button type="button" className={`seg${tab === 'backup' ? ' on' : ''}`} disabled={busy} onClick={() => setTab('backup')}>
            {t('backupTabFull')}
          </button>
          <button type="button" className={`seg${tab === 'custom' ? ' on' : ''}`} disabled={busy} onClick={() => setTab('custom')}>
            {t('backupTabCustom')}
          </button>
        </div>

        {tab === 'backup' ? (
          <>
            <section className="backup-card">
              <h3>{t('fullBackupTitle')}</h3>
              <p className="muted small" style={{ margin: 0 }}>{t('fullBackupDesc')}</p>
              <div>
                <button type="button" className="btn primary" disabled={busy} onClick={runFullBackup}>
                  {busy ? t('exportBusy') : t('fullBackupGo')}
                </button>
              </div>
            </section>

            {onRestore && (
              <section className="backup-card">
                <h3>{t('restoreTitle')}</h3>
                <p className="muted small" style={{ margin: 0 }}>{t('restoreDesc')}</p>
                <label className="btn tonal" style={{ alignSelf: 'flex-start' }}>
                  {t('restoreChoose')}
                  <input
                    type="file"
                    accept=".zip,application/zip"
                    hidden
                    disabled={busy}
                    onChange={(e) => handleSelectBackupFile(e.target.files?.[0])}
                  />
                </label>

                {preview && (
                  <div className="restore-preview">
                    {preview.valid ? (
                      <>
                        <b>{preview.treeName}</b>
                        <span>
                          {t('restorePreview', {
                            people: String(preview.peopleCount),
                            unions: String(preview.unionsCount),
                            photos: String(preview.photosCount),
                            docs: String(preview.docsCount),
                          })}
                        </span>
                        {preview.warnings.length > 0 && (
                          <ul className="restore-warnings">
                            {preview.warnings.map((w, i) => <li key={i}>{w}</li>)}
                          </ul>
                        )}
                        <div>
                          <button type="button" className="btn primary small" disabled={busy} onClick={runRestore}>
                            {busy ? t('restoreBusy') : t('restoreConfirm')}
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="error">{preview.errors.join(' ')}</div>
                    )}
                  </div>
                )}
              </section>
            )}

            {progress && <p className="muted" role="status">{progress}</p>}
            {done && <p role="status">{done}</p>}
            <div className="modal-actions">
              <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>{t('close')}</button>
            </div>
          </>
        ) : (
          <>
            <p className="muted" style={{ margin: 0 }}>{t('exportIntro')}</p>

            <fieldset>
              <legend>{t('exportScope')}</legend>
              <div className="segmented wrap">
                {scopeBtn('all', t('scopeAll', { n: String(counts.all) }))}
                {hasMe && scopeBtn('mine', t('scopeMine', { n: String(counts.mine) }))}
                {from && scopeBtn('from', t('scopeFrom', { name: displayName(graph.people[from], lang), n: String(counts.from) }))}
              </div>
            </fieldset>

            <fieldset>
              <legend>{t('exportDiagram')}</legend>
              <div className="segmented wrap">
                <button className={`seg${opts.diagram === 'full' ? ' on' : ''}`} disabled={busy} onClick={() => set({ diagram: 'full' })}>{t('diagramFull')}</button>
                <button className={`seg${opts.diagram === 'fan' ? ' on' : ''}`} disabled={busy} onClick={() => set({ diagram: 'fan' })}>{t('diagramFan')}</button>
              </div>
            </fieldset>

            <fieldset>
              <legend>{t('exportPerPerson')}</legend>
              <label className="check export-check"><input type="checkbox" checked disabled /><span>{t('exportDetails')}</span></label>
              {check('photos', t('exportPhotos'))}
              {check('docs', t('exportDocs'))}
              {approved && check('research', t('exportResearch'))}
            </fieldset>

            <fieldset>
              <legend>{t('exportMore')}</legend>
              {check('index', t('exportIndex'))}
              {check('gedcom', t('exportGedcom'))}
              {check('living', t('exportLiving'), t('exportLivingHint'))}
            </fieldset>

            {progress && <p className="muted" role="status">{progress}</p>}
            {done && <p role="status">{done}</p>}
            <div className="modal-actions">
              <button className="btn primary" disabled={busy} onClick={runCustomExport}>{busy ? t('exportBusy') : t('exportGo')}</button>
              <button className="btn ghost" disabled={busy} onClick={onClose}>{t('close')}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
