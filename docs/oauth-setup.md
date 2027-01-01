# OAuth & Passwordless Sign-In Provisioning Runbook

This runbook documents how to configure **Google OAuth**, **Apple Sign-In**, and **Email Magic Links** in Supabase Auth for **My Family Tree** (Issue `#23`).

> **Current UI status (`#80`, `#97`):** Only **Google OAuth** is currently exposed on the sign-in screen (Apple OAuth, Email magic link, and **Continue as guest** are not exposed). Sections 2 and 3 below are retained for future re-enablement.

---

## 1. Google OAuth (External Consent Screen Verification)

1. In **Google Cloud Console → APIs & Services → OAuth consent screen**:
   - Set User Type to **External** (for public/closed-beta users).
   - Set **Application home page**, **Privacy Policy URL** (`https://<domain>/privacy.html`), and **Terms of Service URL** (`https://<domain>/terms.html`).
   - Request only non-sensitive scopes: `openid`, `email`, `profile`.
2. In **Credentials → OAuth 2.0 Client IDs**:
   - Authorized redirect URI: `https://<SUPABASE_PROJECT_REF>.supabase.co/auth/v1/callback`.
3. In **Supabase Dashboard → Authentication → Providers → Google**:
   - Paste the Client ID and Client Secret (never commit secrets to git).

---

## 2. Apple Sign-In & 6-Month Private Key Rotation Runbook

### Initial Provisioning
1. In **Apple Developer Portal → Certificates, Identifiers & Profiles**:
   - Create an **App ID** (with *Sign in with Apple* capability enabled).
   - Create a **Service ID** (e.g., `app.myfamilytree.web`), enable *Sign in with Apple*, register the production domain(s) and Return URL `https://<SUPABASE_PROJECT_REF>.supabase.co/auth/v1/callback`.
   - Complete Apple domain verification by hosting Apple's verification file at `/.well-known/apple-developer-domain-association.txt`.
   - Create a **Key** with *Sign in with Apple* enabled and download the `.p8` private key (store securely in your password manager; never commit to git).
2. Generate the JWT client secret (`ES256`, max 180 days expiry) from your Team ID, Key ID, Service ID, and `.p8` key, and paste it into **Supabase Dashboard → Authentication → Providers → Apple**.

### 6-Month Key Rotation Runbook
Apple requires the Sign in with Apple JWT client secret to expire at least every **180 days**:
1. Schedule a recurring calendar reminder every **150 days** (30-day buffer before expiry).
2. Re-generate the ES256 client secret JWT using the existing `.p8` key (or rotate to a new `.p8` key if compromised).
3. Update **Supabase Dashboard → Authentication → Providers → Apple → Secret Key** in both `develop` and `production` projects.
4. Test a fresh Apple Sign-In login on `develop` first, then `production`.

---

## 3. Email Magic Links ("Email me a sign-in link")

1. In **Supabase Dashboard → Authentication → Providers → Email**:
   - Enable **Email** provider and **Confirm email** / **Magic Link**.
2. In **Authentication → URL Configuration**:
   - Add your `develop` and `production` URLs to **Redirect URLs** (including wildcard `https://<domain>/**` so `#join/<code>` invite flows redirect cleanly).
3. Customize the Magic Link email template to reference **My Family Tree** and link to `/privacy.html` and `/terms.html`.
