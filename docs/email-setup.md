# Transactional Email & Custom Domain Runbook

This guide covers setting up reliable transactional email delivery for **My Family Tree** (tracked in [Issue #30](https://github.com/family-tree-ai/family-tree/issues/30)).

> **No Email Invites Policy:** Family member invitations use shareable invite links and QR codes (`#join/<code>`, Issue `#24`) — the platform does **not** send unsolicited invite emails to third parties.

---

## 1. Transactional Email Flows

| Flow | Sender | Trigger | User Opt-Out Control |
|---|---|---|---|
| **Passwordless Magic Links** *(when enabled)* | Supabase Auth Custom SMTP | User requests a sign-in link on the login screen | User-initiated |
| **AI Research Run Completed** | `research-worker` Edge Function → Resend API | Background research run reaches `status = 'completed'` | `Settings → Notifications → Research run completed` (`profiles.notification_prefs.research_completed`) |
| **Cross-Tree Connection Alerts** | `connection-finder` Edge Function → Resend API | Nightly matcher finds a candidate, or a tree owner requests/completes/disconnects a link | `Settings → Notifications → Cross-tree connection match` (`profiles.notification_prefs.connection_match`) |
| **Support Mailbox (`Support by email`)** | Inbound custom domain forwarding/mailbox | User clicks `Support by email` in Landing Page, Settings, Privacy Policy, or Terms of Service | N/A |

All Edge Function emails share [`supabase/functions/_shared/email.ts`](../supabase/functions/_shared/email.ts), include both HTML and plain-text bodies, set `Reply-To` to `SUPPORT_EMAIL`, escape all dynamic fields, and record non-PII delivery status (`sent` / `skipped` / `failed`) in `public.email_delivery_logs` (readable only by `system_admins`).

---

## 2. Custom Domain DNS Authentication (SPF, DKIM, DMARC)

Choose a dedicated sending domain (e.g., `myfamilytree.app` or subdomain `mail.myfamilytree.app`) and verify it in **Resend** (or your SMTP provider):

1. **SPF (`TXT` record on sending domain/subdomain):**
   Authorize Resend / Amazon SES to send on behalf of your sending domain:
   ```text
   Type: TXT
   Name: send.myfamilytree.app   (or @ if using root domain)
   Value: v=spf1 include:amazonses.com ~all
   ```
   *(Use the exact SPF record provided in your Resend domain dashboard.)*

2. **DKIM (`TXT` or `CNAME` records):**
   Add the 1–3 DKIM public-key records issued by Resend (`resend._domainkey.<domain>`). Wait until Resend reports **Verified** before sending production traffic.

3. **DMARC (`TXT` record on `_dmarc.<domain>`):**
   Start with monitoring (`p=none`), then tighten to `p=quarantine` / `p=reject` once aggregate reports confirm 100% alignment:
   ```text
   Type: TXT
   Name: _dmarc.myfamilytree.app
   Value: v=DMARC1; p=quarantine; rua=mailto:dmarc@myfamilytree.app; adkim=s; aspf=s; pct=100
   ```

4. **Dedicated Support Mailbox (`support@<domain>`):**
   Configure Cloudflare Email Routing (or your domain email provider) so `support@myfamilytree.app` and `privacy@myfamilytree.app` route to the designated maintainer/support inbox. Set the public address in GitHub Environment variables (`VITE_SUPPORT_EMAIL`) and Edge Function secrets (`SUPPORT_EMAIL`).

---

## 3. Supabase Edge Function Secrets

Configure these secrets per Supabase project (`family-tree-dev` and `family-tree-prod`) via **Supabase Dashboard → Edge Functions → Secrets** or `supabase secrets set` (never commit secrets to git):

| Secret Name | Example Value | Used By |
|---|---|---|
| `RESEND_API_KEY` | `re_...` | `research-worker`, `connection-finder` |
| `NOTIFICATION_FROM_EMAIL` | `My Family Tree <notifications@myfamilytree.app>` | `research-worker`, `connection-finder` |
| `SUPPORT_EMAIL` | `support@myfamilytree.app` | `Reply-To` header & email footer |
| `APP_PUBLIC_URL` | `https://family-tree-ai.github.io/family-tree/` *(or `/dev/` for dev)* | Deep links to `#view=review` & `#view=connections` |

When `RESEND_API_KEY` is unset (e.g., local development), Edge Functions gracefully skip sending and record `status = 'skipped'` without failing background jobs.

---

## 4. Supabase Auth Custom SMTP (Passwordless Magic Links)

Supabase's built-in email sender is strictly rate-limited (2 emails/hour) and unsuitable for production. Before enabling passwordless email magic links in production:

1. In **Supabase Dashboard → Authentication → SMTP Settings**, enable **Custom SMTP**:
   - **Host:** `smtp.resend.com`
   - **Port:** `465` (SSL) or `587` (STARTTLS)
   - **Username:** `resend`
   - **Password:** Your Resend API key (`re_...`)
   - **Sender email:** `auth@myfamilytree.app`
   - **Sender name:** `My Family Tree`
2. In **Authentication → Email Templates → Magic Link**, customize the template to match the warm-classic brand:
   - Subject: `Sign in to My Family Tree`
   - Body: Include `{{ .ConfirmationURL }}`, note the link expires in 1 hour, and remind recipients they can ignore the email if they did not request it.
3. Verify delivery by sending a test magic link to both Gmail and Outlook accounts and inspecting the raw message headers for `spf=pass`, `dkim=pass`, and `dmarc=pass`.

---

## 5. Verification Checklist

- [ ] Domain shows **Verified** for SPF and DKIM in Resend.
- [ ] `_dmarc` TXT record resolves via `dig TXT _dmarc.<domain>`.
- [ ] `SUPPORT_EMAIL` / `VITE_SUPPORT_EMAIL` routes cleanly to the active support inbox.
- [ ] Test research completion email delivers with `Reply-To: support@...` and respects `notification_prefs.research_completed = false`.
- [ ] Test cross-tree connection notification delivers via `connection-finder` (`{"action":"notify"}`) and respects `notification_prefs.connection_match = false`.
- [ ] Test Supabase Auth magic link email passes SPF/DKIM/DMARC.
