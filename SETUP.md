# Setting Up Google Sign-In & Supabase

> ⚠️ **Never paste in chat** your Google Client Secret, database password, or Supabase `service_role` / secret key.
> Enter them only directly in the Google and Supabase dashboards.

---

## Step 1 — Google: Create an OAuth Client
1. Go to https://console.cloud.google.com and sign in with your Google account.
2. At the top, next to the logo: **Select a project** -> **New project**. Name: `Family Tree` -> **Create**. Make sure the new project is selected.
3. In the menu: **APIs & Services** -> **OAuth consent screen**. If **Get started** appears, click it.
   - **App name:** `My Family Tree`.
   - **User support email:** your email address.
   - **Audience:** choose **External**.
   - **Contact information:** your email address -> agree to the terms -> **Create**.
4. In the Google Auth Platform menu: **Audience** -> **Test users** -> **Add users** -> your Gmail address -> **Save**.
   - While the app is in **Testing** mode, only test users (up to 100) can sign in. That is sufficient for testing.
   - **After the site goes live:**
     - On the **Branding** page, fill in your site URL under **Application home page**.
     - Under **Privacy policy**, enter `<site-url>/privacy.html`.
     - Under **Authorized domains**, add your site's domain.
     - Return to **Audience** -> **Publish app**.
   - The app only requests name, email, and profile picture, so Google does not require special verification.
5. **Clients** -> **Create client**:
   - **Application type:** Web application.
   - **Name:** `Family Tree Web`.
   - **Authorized JavaScript origins** -> **Add URI**: `http://localhost:5173`
   - **Authorized redirect URIs** -> **Add URI**: `https://<your-project-ref>.supabase.co/auth/v1/callback`
   - **Create**.
6. **Client ID** and **Client secret** are displayed. Keep this window open for the next step.

## Step 2 — Supabase: Connect Google (Isolated `develop` & `production` Projects)
We use **two separate Supabase projects** so development and testing never touch production family data:
- **Develop (`family-tree-dev`):**
  - Site URL: `https://family-tree-ai.github.io/family-tree/dev/`
  - Redirect URLs: `http://localhost:5173/**` and `https://family-tree-ai.github.io/family-tree/dev/**`
  - Uses a dedicated **Dev Google OAuth Client** (kept in Testing mode; Authorized JS origins: `http://localhost:5173` and `https://family-tree-ai.github.io`; Authorized redirect URI: `https://<dev-project-ref>.supabase.co/auth/v1/callback`).
- **Production (`family-tree`):**
  - Site URL: `https://family-tree-ai.github.io/family-tree/`
  - Redirect URLs: `https://family-tree-ai.github.io/family-tree/**`
  - Uses a dedicated **Prod Google OAuth Client** (Published; Authorized JS origin: `https://family-tree-ai.github.io`; Authorized redirect URI: `https://<prod-project-ref>.supabase.co/auth/v1/callback`).

For each project in https://supabase.com/dashboard:
1. Open **Authentication** -> **Sign In / Providers** -> **Google**:
   - Toggle on **Enable Sign in with Google**.
   - Paste that environment's **Client ID** and **Client Secret** directly from Google Cloud Console.
   - **Save**.
2. Open **Authentication** -> **URL Configuration** and verify the **Site URL** and **Redirect URLs** match the environment table above.

## Step 3 — Supabase: Apply Database Migrations (Zero Manual SQL Edits)
Schema changes are managed exclusively through **Supabase CLI migrations** under `supabase/migrations/` (never copy-paste schema DDL into the SQL Editor).

1. **Local development (Docker + Supabase CLI):**
   ```bash
   npm run db:reset:local   # applies supabase/migrations/* and synthetic supabase/seed.sql
   ```
2. **Remote `develop` project (`family-tree-dev`):**
   ```bash
   supabase link --project-ref <dev-project-ref>
   supabase db push
   ```
   *(Optionally load `supabase/seed.sql` on `develop` only — **never** on production.)*
3. **Production baseline (one-time for existing `family-tree` prod):**
   ```bash
   supabase link --project-ref <prod-project-ref>
   supabase migration repair --status applied 20261218194743
   supabase db diff   # verify zero schema drift
   ```
4. **Authoring new schema changes:**
   - Run `npm run db:migration:new <descriptive_name>` to generate a timestamped SQL file.
   - Follow **expand-and-contract** (backward-compatible) migrations so live users are never disrupted.

## Step 4 — First Sign-In and Promoting Yourself to Admin
1. In your browser, open http://localhost:5173.
2. Click **Sign in with Google** and pick your account.
   - A "Who are you?" form will appear. The cloud tree is still empty, so fill it in and continue.
3. In Supabase -> **SQL Editor** -> **New query**, run the following statement with your Gmail address:
   ```sql
   update public.profiles set role = 'admin' where email = 'your-email@gmail.com';
   ```
4. Refresh the site. The **Admin** button should now appear.

## Step 5 — Migrate Local Browser Data to the Cloud
1. Go to **Admin** -> **Cloud Migration** tab -> **Upload to Cloud**.
   - This uploads all updates saved in your browser, along with research findings and your decisions on them.
2. After the page reloads: **Admin** -> **Users** -> next to your name -> **Link to person in tree** -> select yourself.
   - The tree will center on you, and your Google profile photo will be added to your card if it does not already have one.

## Step 6 — Test with a Second Account (Recommended)
- Sign in from an incognito window with a different Google account. Try using the name of someone whose parents are already in the tree.
- If the site matches them automatically, they enter as a family member, and any edits they propose appear under **Admin -> Suggestions**.
- If not matched automatically, they see names only, and appear under **Admin -> Users** with an **Approve access** button.

---

## How Automatic Sign-Up Matching Works
- **Conditions for automatic matching:**
  - First name and last name match (in Latin or native script).
  - **All** parents recorded in the tree match the parent names entered.
  - Exactly one person matches, and they are not already linked to another account.
- **Who will not be matched automatically:** Anyone whose parents are not in the tree (for example, spouses who married into the family). Link them manually under **Users**.
- **Rate limit:** Each account gets 3 attempts, preventing the form from being used to probe who is in the tree.

## Permissions
| Role | What they can see | What they can do |
|---|---|---|
| Pending | Names and relationships only | Nothing |
| Family member | Everything | Suggest changes |
| Admin | Everything | Edit directly, approve suggestions, manage users and admins |

Permissions are enforced by the database itself (Row Level Security), not just the UI.
