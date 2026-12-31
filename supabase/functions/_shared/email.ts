// Shared Transactional Email Delivery Helper (Issue #30)
//
// Used by Supabase Edge Functions (`research-worker`, `connection-finder`) to deliver
// reliable transactional notifications via Resend API with:
// - Custom domain From / Reply-To headers (SPF/DKIM/DMARC configured per docs/email-setup.md)
// - Safe HTML escaping (preventing HTML injection in tree/person names)
// - Plain-text fallback alongside warm-classic HTML layout
// - Clear privacy reminders (deceased ancestors only; no email invites)

export interface EmailSendConfig {
  resendApiKey: string | undefined;
  fromEmail: string;
  supportEmail: string;
  appUrl: string;
}

export interface EmailPayload {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export type EmailSendResult =
  | { status: 'sent'; id?: string }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; error: string };

export function readEmailConfig(): EmailSendConfig {
  const supportEmail = Deno.env.get('SUPPORT_EMAIL') ?? 'support@myfamilytree.app';
  return {
    resendApiKey: Deno.env.get('RESEND_API_KEY'),
    fromEmail: Deno.env.get('NOTIFICATION_FROM_EMAIL') ?? 'My Family Tree <notifications@myfamilytree.app>',
    supportEmail,
    appUrl: Deno.env.get('APP_PUBLIC_URL') ?? 'https://family-tree-ai.github.io/family-tree/',
  };
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function wrapEmailLayout(title: string, bodyHtml: string, ctaLabel: string, ctaHref: string, supportEmail: string): string {
  const safeTitle = escapeHtml(title);
  const safeCta = escapeHtml(ctaLabel);
  const safeHref = escapeHtml(ctaHref);
  const safeSupport = escapeHtml(supportEmail);

  return `<!doctype html>
<html lang="en">
<body style="margin:0;padding:24px;background:#f6f1ea;color:#2b2a26;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#fffdf8;border:1px solid #e3dbcd;border-radius:14px;padding:28px 24px;">
    <p style="margin:0 0 12px;font-size:13px;font-weight:700;color:#41702f;letter-spacing:0.02em;">MY FAMILY TREE</p>
    <h1 style="margin:0 0 14px;font-size:20px;line-height:1.35;color:#2b2a26;">${safeTitle}</h1>
    <div style="font-size:15px;line-height:1.6;color:#2b2a26;">${bodyHtml}</div>
    <p style="margin:22px 0;">
      <a href="${safeHref}" style="display:inline-block;background:#41702f;color:#ffffff;text-decoration:none;font-weight:600;padding:11px 20px;border-radius:999px;">${safeCta}</a>
    </p>
    <hr style="border:none;border-top:1px solid #e3dbcd;margin:20px 0 14px;" />
    <p style="margin:0;font-size:12px;line-height:1.5;color:#6b665c;">
      Manage your email notification preferences anytime in <strong>Settings &rarr; Notifications</strong>.<br />
      Need help? Contact us at <a href="mailto:${safeSupport}" style="color:#41702f;">${safeSupport}</a>.
    </p>
  </div>
</body>
</html>`;
}

export function buildResearchCompletedEmail(params: {
  recipientName?: string | null;
  treeName: string;
  provider: string;
  proposalsCount: number;
  appUrl: string;
  supportEmail: string;
}): Omit<EmailPayload, 'to'> {
  const greeting = params.recipientName ? `Hello ${escapeHtml(params.recipientName)},` : 'Hello,';
  const safeTree = escapeHtml(params.treeName);
  const safeProvider = escapeHtml(params.provider);
  const count = Math.max(0, Math.round(params.proposalsCount));
  const reviewUrl = `${params.appUrl.replace(/#.*$/, '')}#view=review`;

  const subject =
    count > 0
      ? `My Family Tree: ${count} new research proposal${count === 1 ? '' : 's'} ready for "${params.treeName}"`
      : `My Family Tree: AI research run finished for "${params.treeName}"`;

  const summaryHtml =
    count > 0
      ? `<p>${greeting}</p>
         <p>Your AI research run (${safeProvider}) for <strong>${safeTree}</strong> finished with <strong>${count} private proposal${count === 1 ? '' : 's'}</strong> ready for your review.</p>
         <p>Proposals remain private to you until you choose to submit them to your family tree. Only deceased ancestors are ever researched.</p>`
      : `<p>${greeting}</p>
         <p>Your AI research run (${safeProvider}) for <strong>${safeTree}</strong> has finished. No new sourced proposals were found this time.</p>`;

  const text = [
    params.recipientName ? `Hello ${params.recipientName},` : 'Hello,',
    '',
    count > 0
      ? `Your AI research run (${params.provider}) for "${params.treeName}" finished with ${count} private proposal${count === 1 ? '' : 's'} ready for review.`
      : `Your AI research run (${params.provider}) for "${params.treeName}" has finished with no new sourced proposals.`,
    'Only deceased ancestors are ever researched, and proposals stay private until you review them.',
    '',
    `Open My Family Tree: ${reviewUrl}`,
    `Support: ${params.supportEmail}`,
  ].join('\n');

  return {
    subject,
    html: wrapEmailLayout(
      count > 0 ? 'Your AI research proposals are ready' : 'Your AI research run finished',
      summaryHtml,
      'Review proposals',
      reviewUrl,
      params.supportEmail,
    ),
    text,
  };
}

export function buildConnectionNotificationEmail(params: {
  treeName: string;
  kind: string;
  matchScore?: number | null;
  appUrl: string;
  supportEmail: string;
}): Omit<EmailPayload, 'to'> {
  const safeTree = escapeHtml(params.treeName);
  const confidence = params.matchScore ? ` (${Math.round(params.matchScore)}% match confidence)` : '';
  const connectionsUrl = `${params.appUrl.replace(/#.*$/, '')}#view=connections`;

  const subject =
    params.kind === 'consent_requested'
      ? `My Family Tree: A family wants to connect with "${params.treeName}"`
      : params.kind === 'linked'
        ? `My Family Tree: Your tree "${params.treeName}" is now connected`
        : params.kind === 'disconnected'
          ? `My Family Tree: A cross-tree connection was disconnected`
          : `My Family Tree: Possible shared ancestor found for "${params.treeName}"`;

  const bodyHtml = `<p>Hello,</p>
    <p>There is a cross-tree connection update for <strong>${safeTree}</strong>${escapeHtml(confidence)}.</p>
    <p>Only deceased ancestors are ever compared or shared across trees, and nothing is linked until both tree owners explicitly agree.</p>`;

  const text = [
    'Hello,',
    '',
    `There is a cross-tree connection update for "${params.treeName}"${confidence}.`,
    'Only deceased ancestors are ever compared or shared across trees, and nothing is linked until both tree owners explicitly agree.',
    '',
    `Review in My Family Tree: ${connectionsUrl}`,
    `Support: ${params.supportEmail}`,
  ].join('\n');

  return {
    subject,
    html: wrapEmailLayout('Cross-tree connection update', bodyHtml, 'Review connection', connectionsUrl, params.supportEmail),
    text,
  };
}

export async function sendTransactionalEmail(
  config: EmailSendConfig,
  payload: EmailPayload,
): Promise<EmailSendResult> {
  if (!config.resendApiKey) {
    return { status: 'skipped', reason: 'RESEND_API_KEY not configured' };
  }

  try {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.resendApiKey}`,
      },
      body: JSON.stringify({
        from: config.fromEmail,
        reply_to: config.supportEmail,
        to: [payload.to],
        subject: payload.subject,
        html: payload.html,
        text: payload.text,
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!resp.ok) {
      const msg = await resp.text().catch(() => `HTTP ${resp.status}`);
      return { status: 'failed', error: msg.slice(0, 250) };
    }

    const body = (await resp.json().catch(() => ({}))) as { id?: string };
    return { status: 'sent', id: body.id };
  } catch (err) {
    return {
      status: 'failed',
      error: (err instanceof Error ? err.message : String(err)).slice(0, 250),
    };
  }
}
