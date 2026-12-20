import { useLang } from '../lib/LangContext';

interface Props {
  pendingSuggestions: number;
  pendingFindings: number;
  canInvite: boolean;
  memberCount: number;
  onOpenSuggestions: () => void;
  onOpenResearch: () => void;
  onOpenInvite: () => void;
  onDismiss: () => void;
}

/** Contextual "Next step" prompt card shown above the tree for editors and owners. */
export function NextStepBanner({
  pendingSuggestions,
  pendingFindings,
  canInvite,
  memberCount,
  onOpenSuggestions,
  onOpenResearch,
  onOpenInvite,
  onDismiss,
}: Props) {
  const { t } = useLang();

  let text = '';
  let actionLabel = '';
  let onAction: (() => void) | null = null;

  if (pendingSuggestions > 0) {
    text = t('nextStepSuggestions', { n: String(pendingSuggestions) });
    actionLabel = t('tabSuggestions');
    onAction = onOpenSuggestions;
  } else if (pendingFindings > 0) {
    text = t('nextStepResearch', { n: String(pendingFindings) });
    actionLabel = t('tabResearch');
    onAction = onOpenResearch;
  } else if (canInvite && memberCount <= 1) {
    text = t('nextStepInvite');
    actionLabel = t('inviteFamilyTitle');
    onAction = onOpenInvite;
  }

  if (!onAction) return null;

  return (
    <div className="banner next-step-banner" role="region" aria-label={t('nextStepLabel')}>
      <span><b>{t('nextStepLabel')}:</b> {text}</span>
      <div className="next-step-actions">
        <button type="button" className="btn primary small" onClick={onAction}>{actionLabel}</button>
        <button type="button" className="btn ghost small" onClick={onDismiss} aria-label={t('close')}>×</button>
      </div>
    </div>
  );
}
