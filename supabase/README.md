# Supabase setup

This app uses a phrase gate backed by the `cv-gateway` Edge Function. The browser sends a public project URL and publishable key; the function keeps the access phrase and Supabase secret key server-side.

## Create and link the project

Create a Supabase project, install the Supabase CLI using its official instructions, then run `supabase login` and `supabase link --project-ref <your-project-ref>` from the repository root.

Apply the table migration and deploy the function:

```powershell
supabase db push
supabase functions deploy cv-gateway --no-verify-jwt
```

`verify_jwt` is disabled only for `cv-gateway` because the function verifies its own expiring session tokens. Never put a secret key in the website.

## Set Function configuration

In Supabase Dashboard → Edge Functions → Secrets, set:

- `CV_GATE_PASSPHRASE`: your private access phrase, at least 12 characters. Choose a phrase that is hard to guess and do not put it in this repository. Anyone who knows this phrase can sign in.
- `CV_SESSION_SECRET`: at least 32 random bytes, encoded as text; this is used to hash client IPs for login throttling.
- `CV_ALLOWED_ORIGINS`: comma-separated origins allowed to call the function, for example the exact GitHub Pages origin and local development origins. Enter origins only, with no path.

The function reads `SUPABASE_URL` and `SUPABASE_SECRET_KEYS` from the Supabase runtime. The secret key must remain in that runtime and must never be copied to browser configuration.

## Configure the browser

In `scripts/supabase-config.js`, set the public project URL and publishable key from the Supabase project's API settings:

```js
window.CV_SUPABASE_CONFIG = {
  url: "https://<your-project-ref>.supabase.co",
  publishableKey: "sb_publishable_..."
};
```

The publishable key is visible to website visitors; database access remains blocked by revoked table grants and the Edge Function's session checks. Add the exact deployed website origin to `CV_ALLOWED_ORIGINS` before deploying the function. On GitHub Pages, the origin has the form `https://<owner>.github.io`.

Before deploying the new app, export a JSON backup from the current version. The new source removes the CV owner's personal content from static files. Sign in on the browser that currently holds the CV; if Supabase has no CV yet, that browser's existing `cv_data` draft is uploaded as the initial remote baseline. Other devices then load that saved remote document. JSON import is available if you need to restore a backup.
