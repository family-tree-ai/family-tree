import { useMemo, useState } from 'react';
import type { FamilyData, Person, Union } from '../types';
import { parseGedcom, type GedcomImportPreview } from '../lib/gedcomImport';
import { formatAbuseError, validateGedcomPeopleCount } from '../lib/quotas';
import { isTurnstileEnabled, verifyTurnstileToken } from '../lib/turnstile';
import { cloudStore } from '../data/cloudStore';
import { useLang } from '../lib/LangContext';
import { Icon } from './Icons';
import { TurnstileWidget } from './TurnstileWidget';

interface Props {
  defaultFirstName?: string;
  defaultLastName?: string;
  onCreated: (result: { treeId: string; startResearch: boolean }) => Promise<void>;
  onClose?: () => void;
  onLegacyClaim?: () => void;
  onSignOut?: () => void;
}

type Mode = 'wizard' | 'gedcom';
type Step = 1 | 2 | 3;

interface DraftFamily {
  treeName: string;
  selfFirst: string;
  selfLast: string;
  selfBirth: string;
  fatherFirst: string;
  fatherLast: string;
  fatherDeceased: boolean;
  motherFirst: string;
  motherLast: string;
  motherDeceased: boolean;
  pgFather: string;
  pgMother: string;
  mgFather: string;
  mgMother: string;
}

function buildWizardFamily(d: DraftFamily): { data: FamilyData; homePersonId: string } {
  const people: Record<string, Person> = {};
  const unions: Record<string, Union> = {};
  const selfId = 'p-self';
  const last = d.selfLast.trim();

  people[selfId] = {
    id: selfId,
    firstName: d.selfFirst.trim() || 'Me',
    lastName: last,
    sex: 'U',
    deceased: false,
    ...(d.selfBirth.trim() ? { birth: { date: d.selfBirth.trim() } } : {}),
  };

  const parentIds: string[] = [];
  if (d.fatherFirst.trim()) {
    people['p-father'] = {
      id: 'p-father',
      firstName: d.fatherFirst.trim(),
      lastName: d.fatherLast.trim() || last,
      sex: 'M',
      deceased: d.fatherDeceased,
    };
    parentIds.push('p-father');
  }
  if (d.motherFirst.trim()) {
    people['p-mother'] = {
      id: 'p-mother',
      firstName: d.motherFirst.trim(),
      lastName: d.motherLast.trim() || last,
      sex: 'F',
      deceased: d.motherDeceased,
    };
    parentIds.push('p-mother');
  }
  if (parentIds.length) {
    unions['u-parents'] = {
      id: 'u-parents',
      partners: parentIds,
      children: [selfId],
      kind: 'married',
    };
  }

  const pgIds: string[] = [];
  if (d.pgFather.trim()) {
    people['p-pgf'] = { id: 'p-pgf', firstName: d.pgFather.trim(), lastName: d.fatherLast.trim() || last, sex: 'M', deceased: true };
    pgIds.push('p-pgf');
  }
  if (d.pgMother.trim()) {
    people['p-pgm'] = { id: 'p-pgm', firstName: d.pgMother.trim(), lastName: d.fatherLast.trim() || last, sex: 'F', deceased: true };
    pgIds.push('p-pgm');
  }
  if (pgIds.length && people['p-father']) {
    unions['u-paternal-gp'] = { id: 'u-paternal-gp', partners: pgIds, children: ['p-father'], kind: 'married' };
  }

  const mgIds: string[] = [];
  if (d.mgFather.trim()) {
    people['p-mgf'] = { id: 'p-mgf', firstName: d.mgFather.trim(), lastName: d.motherLast.trim() || last, sex: 'M', deceased: true };
    mgIds.push('p-mgf');
  }
  if (d.mgMother.trim()) {
    people['p-mgm'] = { id: 'p-mgm', firstName: d.mgMother.trim(), lastName: d.motherLast.trim() || last, sex: 'F', deceased: true };
    mgIds.push('p-mgm');
  }
  if (mgIds.length && people['p-mother']) {
    unions['u-maternal-gp'] = { id: 'u-maternal-gp', partners: mgIds, children: ['p-mother'], kind: 'married' };
  }

  return { data: { people, unions }, homePersonId: selfId };
}

export function OnboardingWizard({
  defaultFirstName = '',
  defaultLastName = '',
  onCreated,
  onClose,
  onLegacyClaim,
  onSignOut,
}: Props) {
  const { t } = useLang();
  const [mode, setMode] = useState<Mode>('wizard');
  const [step, setStep] = useState<Step>(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [draft, setDraft] = useState<DraftFamily>({
    treeName: defaultLastName ? `${defaultLastName} Family Tree` : '',
    selfFirst: defaultFirstName,
    selfLast: defaultLastName,
    selfBirth: '',
    fatherFirst: '',
    fatherLast: defaultLastName,
    fatherDeceased: false,
    motherFirst: '',
    motherLast: '',
    motherDeceased: false,
    pgFather: '',
    pgMother: '',
    mgFather: '',
    mgMother: '',
  });

  // GEDCOM import state
  const [gedTreeName, setGedTreeName] = useState('');
  const [gedPreview, setGedPreview] = useState<GedcomImportPreview | null>(null);
  const [gedFileName, setGedFileName] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);

  const wizardBuilt = useMemo(() => buildWizardFamily(draft), [draft]);
  const wizardCount = Object.keys(wizardBuilt.data.people).length;

  const handleGedcomFile = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    setGedFileName(file.name);
    if (!gedTreeName) {
      setGedTreeName(file.name.replace(/\.(ged|gedcom)$/i, '').replace(/[_-]+/g, ' ').trim() || 'My Family Tree');
    }
    const buf = await file.arrayBuffer();
    const preview = parseGedcom(buf, `g${Date.now().toString(36)}`);
    const quotaCheck = validateGedcomPeopleCount(preview.stats.peopleCount);
    if (!quotaCheck.ok) {
      setError(formatAbuseError(new Error(quotaCheck.code), t));
    }
    setGedPreview(preview);
  };

  const finishWizard = async (startResearch: boolean) => {
    const name = draft.treeName.trim() || `${draft.selfLast.trim() || draft.selfFirst.trim() || 'My'} Family Tree`;
    setBusy(true);
    setError('');
    try {
      const res = await cloudStore.createMyTree({
        name,
        people: Object.values(wizardBuilt.data.people),
        unions: Object.values(wizardBuilt.data.unions),
        homePersonId: wizardBuilt.homePersonId,
        visibility: 'public',
      });
      await onCreated({ treeId: res.tree_id, startResearch });
    } catch (e) {
      setError(formatAbuseError(e, t));
      setBusy(false);
    }
  };

  const finishGedcom = async (startResearch: boolean) => {
    if (!gedPreview || gedPreview.errors.length > 0 || gedPreview.stats.peopleCount === 0) return;
    const quotaCheck = validateGedcomPeopleCount(gedPreview.stats.peopleCount);
    if (!quotaCheck.ok) {
      setError(formatAbuseError(new Error(quotaCheck.code), t));
      return;
    }
    const name = gedTreeName.trim() || 'Imported Family Tree';
    setBusy(true);
    setError('');
    try {
      if (isTurnstileEnabled()) {
        await verifyTurnstileToken(turnstileToken, 'gedcom_import');
      }
      const res = await cloudStore.createMyTree({
        name,
        people: Object.values(gedPreview.data.people),
        unions: Object.values(gedPreview.data.unions),
        homePersonId: gedPreview.homePersonId,
        visibility: 'public',
      });
      await onCreated({ treeId: res.tree_id, startResearch });
    } catch (e) {
      setError(formatAbuseError(e, t));
      setBusy(false);
      if (isTurnstileEnabled()) setTurnstileReset((n) => n + 1);
    }
  };

  const p = wizardBuilt.data.people;

  return (
    <div className="onboarding-wrap">
      <div className="onboarding-card" role="dialog" aria-label={t('onboardingTitle')}>
        <div className="settings-head">
          <div>
            <h2 style={{ margin: 0 }}>{t('onboardingTitle')}</h2>
            <p className="muted small" style={{ margin: '4px 0 0' }}>{t('onboardingSubtitle')}</p>
          </div>
          {onClose && (
            <button type="button" className="icon-btn big" onClick={onClose} aria-label={t('close')}>
              <Icon name="close" />
            </button>
          )}
        </div>

        <div className="segmented" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'wizard'} className={`seg${mode === 'wizard' ? ' on' : ''}`} onClick={() => setMode('wizard')}>
            {t('onboardingModeWizard')}
          </button>
          <button type="button" role="tab" aria-selected={mode === 'gedcom'} className={`seg${mode === 'gedcom' ? ' on' : ''}`} onClick={() => setMode('gedcom')}>
            {t('onboardingModeGedcom')}
          </button>
        </div>

        {mode === 'wizard' ? (
          <div className="onboarding-body">
            <div className="onboarding-steps" aria-label="Progress">
              <span className={`step-pill${step === 1 ? ' on' : step > 1 ? ' done' : ''}`}>1. {t('onboardingStepYou')}</span>
              <span className={`step-pill${step === 2 ? ' on' : step > 2 ? ' done' : ''}`}>2. {t('onboardingStepParents')}</span>
              <span className={`step-pill${step === 3 ? ' on' : ''}`}>3. {t('onboardingStepGrandparents')}</span>
            </div>

            {/* Live mini-tree SVG preview */}
            <div className="mini-tree-preview" aria-label={t('onboardingMiniTree')}>
              <svg viewBox="0 0 360 132" width="100%" height="120" role="img">
                {/* Connectors */}
                {(p['p-pgf'] || p['p-pgm']) && p['p-father'] && <line x1="90" y1="26" x2="115" y2="58" stroke="var(--line)" strokeWidth="1.5" />}
                {(p['p-mgf'] || p['p-mgm']) && p['p-mother'] && <line x1="270" y1="26" x2="245" y2="58" stroke="var(--line)" strokeWidth="1.5" />}
                {(p['p-father'] || p['p-mother']) && <line x1="180" y1="74" x2="180" y2="96" stroke="var(--accent)" strokeWidth="1.5" />}
                {p['p-father'] && p['p-mother'] && <line x1="115" y1="68" x2="245" y2="68" stroke="var(--accent)" strokeWidth="1.5" />}

                {/* Grandparents row */}
                <g opacity={p['p-pgf'] ? 1 : 0.3}>
                  <rect x="14" y="8" width="70" height="22" rx="6" fill="var(--surface)" stroke="var(--line)" />
                  <text x="49" y="23" textAnchor="middle" fontSize="10" fill="var(--ink)">{p['p-pgf']?.firstName || 'GP'}</text>
                </g>
                <g opacity={p['p-pgm'] ? 1 : 0.3}>
                  <rect x="94" y="8" width="70" height="22" rx="6" fill="var(--surface)" stroke="var(--line)" />
                  <text x="129" y="23" textAnchor="middle" fontSize="10" fill="var(--ink)">{p['p-pgm']?.firstName || 'GM'}</text>
                </g>
                <g opacity={p['p-mgf'] ? 1 : 0.3}>
                  <rect x="196" y="8" width="70" height="22" rx="6" fill="var(--surface)" stroke="var(--line)" />
                  <text x="231" y="23" textAnchor="middle" fontSize="10" fill="var(--ink)">{p['p-mgf']?.firstName || 'GP'}</text>
                </g>
                <g opacity={p['p-mgm'] ? 1 : 0.3}>
                  <rect x="276" y="8" width="70" height="22" rx="6" fill="var(--surface)" stroke="var(--line)" />
                  <text x="311" y="23" textAnchor="middle" fontSize="10" fill="var(--ink)">{p['p-mgm']?.firstName || 'GM'}</text>
                </g>

                {/* Parents row */}
                <g opacity={p['p-father'] ? 1 : 0.35}>
                  <rect x="65" y="54" width="100" height="26" rx="8" fill="var(--surface)" stroke="var(--accent)" />
                  <text x="115" y="71" textAnchor="middle" fontSize="11" fill="var(--ink)">{p['p-father']?.firstName || t('fatherName')}</text>
                </g>
                <g opacity={p['p-mother'] ? 1 : 0.35}>
                  <rect x="195" y="54" width="100" height="26" rx="8" fill="var(--surface)" stroke="var(--accent)" />
                  <text x="245" y="71" textAnchor="middle" fontSize="11" fill="var(--ink)">{p['p-mother']?.firstName || t('motherName')}</text>
                </g>

                {/* Self node */}
                <rect x="120" y="96" width="120" height="28" rx="10" fill="var(--accent)" />
                <text x="180" y="114" textAnchor="middle" fontSize="12" fontWeight="600" fill="#fff">
                  {p['p-self']?.firstName || t('onboardingStepYou')}
                </text>
              </svg>
            </div>

            {step === 1 && (
              <div className="grid2">
                <label className="field">
                  <span>{t('firstName')}</span>
                  <input value={draft.selfFirst} onChange={(e) => setDraft({ ...draft, selfFirst: e.target.value })} />
                </label>
                <label className="field">
                  <span>{t('lastName')}</span>
                  <input
                    value={draft.selfLast}
                    onChange={(e) => setDraft({ ...draft, selfLast: e.target.value, fatherLast: draft.fatherLast || e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>{t('onboardingTreeName')}</span>
                  <input value={draft.treeName} placeholder="Cohen Family Tree" onChange={(e) => setDraft({ ...draft, treeName: e.target.value })} />
                </label>
                <label className="field">
                  <span>{t('onboardingBirthYearOpt')}</span>
                  <input dir="ltr" placeholder="1985" value={draft.selfBirth} onChange={(e) => setDraft({ ...draft, selfBirth: e.target.value })} />
                </label>
              </div>
            )}

            {step === 2 && (
              <div className="grid2">
                <label className="field">
                  <span>{t('fatherName')}</span>
                  <input value={draft.fatherFirst} onChange={(e) => setDraft({ ...draft, fatherFirst: e.target.value })} />
                </label>
                <label className="field">
                  <span>{t('motherName')}</span>
                  <input value={draft.motherFirst} onChange={(e) => setDraft({ ...draft, motherFirst: e.target.value })} />
                </label>
                <label className="ai-key-check">
                  <input type="checkbox" checked={draft.fatherDeceased} onChange={(e) => setDraft({ ...draft, fatherDeceased: e.target.checked })} />
                  <span>{t('deceased')} ({t('fatherName')})</span>
                </label>
                <label className="ai-key-check">
                  <input type="checkbox" checked={draft.motherDeceased} onChange={(e) => setDraft({ ...draft, motherDeceased: e.target.checked })} />
                  <span>{t('deceased')} ({t('motherName')})</span>
                </label>
              </div>
            )}

            {step === 3 && (
              <div className="grid2">
                <label className="field">
                  <span>{t('onboardingPaternalGrandfather')}</span>
                  <input value={draft.pgFather} onChange={(e) => setDraft({ ...draft, pgFather: e.target.value })} />
                </label>
                <label className="field">
                  <span>{t('onboardingPaternalGrandmother')}</span>
                  <input value={draft.pgMother} onChange={(e) => setDraft({ ...draft, pgMother: e.target.value })} />
                </label>
                <label className="field">
                  <span>{t('onboardingMaternalGrandfather')}</span>
                  <input value={draft.mgFather} onChange={(e) => setDraft({ ...draft, mgFather: e.target.value })} />
                </label>
                <label className="field">
                  <span>{t('onboardingMaternalGrandmother')}</span>
                  <input value={draft.mgMother} onChange={(e) => setDraft({ ...draft, mgMother: e.target.value })} />
                </label>
              </div>
            )}

            {error && <p className="error">{error}</p>}

            <div className="onboarding-actions">
              {step > 1 && (
                <button type="button" className="btn ghost small" disabled={busy} onClick={() => setStep((s) => (s - 1) as Step)}>
                  ← {t('onboardingBack')}
                </button>
              )}
              {step < 3 ? (
                <>
                  <button type="button" className="btn ghost small" disabled={busy} onClick={() => finishWizard(false)}>
                    {t('onboardingSkipForNow')}
                  </button>
                  <button type="button" className="btn primary small" disabled={busy} onClick={() => setStep((s) => (s + 1) as Step)}>
                    {t('continue')} →
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="btn tonal small" disabled={busy} onClick={() => finishWizard(true)}>
                    {t('onboardingCreateAndResearch')}
                  </button>
                  <button type="button" className="btn primary small" disabled={busy} onClick={() => finishWizard(false)}>
                    {t('onboardingCreateTree', { n: String(wizardCount) })}
                  </button>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="onboarding-body">
            <label className="field">
              <span>{t('onboardingTreeName')}</span>
              <input value={gedTreeName} placeholder="My Family Tree" onChange={(e) => setGedTreeName(e.target.value)} />
            </label>
            <label className="field">
              <span>{t('onboardingGedcomPick')}</span>
              <input type="file" accept=".ged,.gedcom,text/plain" onChange={(e) => handleGedcomFile(e.target.files?.[0])} />
            </label>

            {gedPreview && (
              <div className="gedcom-preview-box">
                <div className="ai-key-card-head">
                  <b>{gedFileName}</b>
                  <span className="role-chip">{gedPreview.encoding}</span>
                </div>
                <p className="muted small" style={{ margin: '6px 0' }}>
                  {t('onboardingGedcomSummary', {
                    people: String(gedPreview.stats.peopleCount),
                    unions: String(gedPreview.stats.unionsCount),
                    living: String(gedPreview.stats.livingCount),
                    deceased: String(gedPreview.stats.deceasedCount),
                  })}
                </p>
                {gedPreview.errors.map((err, i) => (
                  <p key={i} className="error" style={{ margin: '4px 0' }}>{err}</p>
                ))}
                {gedPreview.warnings.length > 0 && (
                  <p className="muted small" style={{ margin: '4px 0' }}>
                    {gedPreview.warnings.slice(0, 3).join(' · ')}
                  </p>
                )}
              </div>
            )}

            {error && <p className="error">{error}</p>}

            <TurnstileWidget action="gedcom_import" resetSignal={turnstileReset} onToken={setTurnstileToken} />

            <div className="onboarding-actions">
              <button
                type="button"
                className="btn tonal small"
                disabled={busy || !gedPreview || gedPreview.errors.length > 0 || gedPreview.stats.peopleCount === 0 || (isTurnstileEnabled() && !turnstileToken)}
                onClick={() => finishGedcom(true)}
              >
                {t('onboardingCreateAndResearch')}
              </button>
              <button
                type="button"
                className="btn primary small"
                disabled={busy || !gedPreview || gedPreview.errors.length > 0 || gedPreview.stats.peopleCount === 0 || (isTurnstileEnabled() && !turnstileToken)}
                onClick={() => finishGedcom(false)}
              >
                {t('onboardingImportGedcomBtn')}
              </button>
            </div>
          </div>
        )}

        {/* Privacy explainer cards ("Who sees what") */}
        <div className="privacy-explainer-grid">
          <div className="privacy-explainer-card">
            <b>{t('privacyCardDeceasedTitle')}</b>
            <p className="muted small">{t('privacyCardDeceasedBody')}</p>
          </div>
          <div className="privacy-explainer-card">
            <b>{t('privacyCardLivingTitle')}</b>
            <p className="muted small">{t('privacyCardLivingBody')}</p>
          </div>
        </div>

        {(onLegacyClaim || onSignOut) && (
          <div className="onboarding-footer">
            {onLegacyClaim && (
              <button type="button" className="link-btn small" onClick={onLegacyClaim}>
                {t('onboardingClaimExisting')}
              </button>
            )}
            {onSignOut && (
              <button type="button" className="link-btn small" onClick={onSignOut}>
                {t('signOut')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
