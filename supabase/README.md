# Supabase production setup

The browser calls one Edge Function, `cv-gateway`. The function verifies the private access phrase and its expiring session token, then reads or writes one CV document using a server-side Supabase key. The browser publishable key is intentionally public; the database tables have RLS enabled and no grants for browser roles.

## 1. Configure server-only secrets

In Supabase Dashboard → Edge Functions → Secrets, set:

- `CV_GATE_PASSPHRASE`: a fresh, unique, hard-to-guess phrase with at least 12 characters. Do not reuse a phrase shared in chat or put it in this repository. Anyone who knows it can access the CV.
- `CV_SESSION_SECRET`: at least 32 random bytes, encoded as text. Generate one locally with Node: `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Paste it directly into Supabase Secrets; do not save it in this repository.
- `CV_ALLOWED_ORIGINS`: the exact production site origin, such as `https://your-domain.example`. Use the origin shown in the deployed app's address bar, with no path or trailing slash. Add a localhost origin only if you need local browser development.

Supabase injects `SUPABASE_URL` and `SUPABASE_SECRET_KEYS` into Edge Functions. The function reads the default server secret key from that runtime value, with the legacy service-role variable as fallback. Do not copy either server key into browser config. This function imports `supabase-js` directly for Deno; no front-end package or `@supabase/server` installation is needed.

## 2. Apply the database and deploy the function

The project ref for the configured URL is `bnrbdbhebosdkbkqfyls`. Install the Supabase CLI using its official instructions, then run from the repository root:

```powershell
supabase login
supabase link --project-ref bnrbdbhebosdkbkqfyls
supabase db push
supabase functions deploy cv-gateway
```

Review the migration before applying it. `supabase/config.toml` disables platform JWT verification only for `cv-gateway`; the function performs its own phrase and session checks. Other Edge Functions keep their default JWT verification.

## 3. Configure GitHub Pages without committing keys

In GitHub, open **Settings → Secrets and variables → Actions** and add these repository secrets:

- `SUPABASE_URL`: the project URL.
- `SUPABASE_PUBLISHABLE_KEY`: the project's publishable key.

Then set **Settings → Pages → Build and deployment → Source** to **GitHub Actions**. The workflow builds the site and writes these values to `scripts/supabase-config.local.js` in the deployment artifact only; it never commits that generated file. The checked-in config contains empty defaults.

The publishable key is designed for browser use and will be visible to visitors in the deployed site. It is not an admin credential. Database access is protected by the Edge Function's custom session checks and database grants. Keep `SUPABASE_SECRET_KEYS`, `CV_GATE_PASSPHRASE`, and `CV_SESSION_SECRET` only in Supabase Edge Function Secrets; never add them to GitHub Actions or browser config.

For local development, create `scripts/supabase-config.local.js` with the project's URL and publishable key. That file is ignored by Git. Never put the server key or access phrase there.

## 4. Preserve and seed the current CV

Before changing the deployed app, export a JSON backup from the current version. The old editor automatically stored its current CV in that browser's `localStorage.cv_data`. On the first successful sign-in, if Supabase has no document, the new app uploads that saved CV and density as the remote baseline. Other devices then load the same remote document. If you have no saved local draft, import the JSON backup after signing in.

## 5. Production smoke check

After deployment, verify from the deployed site:

1. The access phrase unlocks the editor and the initial CV appears on the original device.
2. The status changes to **Synced** after the initial upload and after an edit.
3. A second device can sign in and sees that same CV.
4. A wrong phrase is rejected; signing out hides the editor immediately.
5. The Supabase Data API does not expose `cv_documents`, `cv_sessions`, or `cv_login_attempts` to `anon` or `authenticated` roles.
