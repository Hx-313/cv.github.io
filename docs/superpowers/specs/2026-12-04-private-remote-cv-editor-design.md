# Private Remote CV Editor and Guided Editing Design

**Date:** 2026-12-04

**Status:** Draft for user review

## Goal

Keep one personal CV private and available across the user's devices. Preserve the existing CV document design, A4 pagination, and print output. Replace the long split editor with a guided full-screen form and a separate full-screen preview.

## Confirmed decisions

- Use a phrase-only access gate; do not require email or Supabase Auth accounts.
- The user selected the side-rail stepper layout (option B).
- Form and Preview each occupy the full workspace, switched by a persistent Form / Preview control.
- Keep the current CV template and print layout. The requested heading changes are the only document presentation change.
- Keep Projects and Certifications headings editable. Projects defaults to “Highlighted Projects.” Other headings remain fixed while their content remains editable.
- Preserve JSON import and export.
- The auth phrase shared in chat will not be stored in the repository. Configure a new private phrase directly as a Supabase Function secret.

## Current behavior and privacy gap

The editor currently stores its working document in `localStorage`. Its Sync Key interface does not provide a remote store by default; it copies a second local cache. The default personal CV is also embedded in `scripts/data.js`, and the share-link action encodes the full CV into a URL hash.

A login screen alone would not protect either data path. The new app must not ship personal CV content in its static JavaScript, and it must not keep a public share link that bypasses the access gate.

## Architecture

The app remains a static GitHub Pages site. Its browser code calls one Supabase Edge Function with `fetch`; it does not access the database API directly. The Edge Function is the only path to CV data.

The function supports `login`, `load`, `save`, and `logout` actions. It checks the passphrase against `CV_GATE_PASSPHRASE`, which is set in Supabase Function secrets. It issues random 256-bit per-browser session tokens with a 30-day expiry and stores only token hashes in a private `cv_sessions` table. The browser stores the token, never the passphrase. Logout revokes the session. The function throttles failed attempts to five per client IP in a 15-minute window.

All non-login requests must include a valid, unexpired, non-revoked session token. The function validates the request shape and document size before reading or writing data. It uses a Supabase secret key server-side; that key is never shipped to the browser. The function URL and Supabase publishable key are public configuration values, not access controls.

The `cv_documents` table stores one row (`id = 1`) with the CV JSON document, an integer revision, and `updated_at`. The document JSON includes editable section titles. `cv_sessions` stores a token hash, expiry, and revocation time. `cv_login_attempts` stores only a keyed hash of the client IP and its lockout window. RLS is enabled and direct `anon` and `authenticated` access is revoked; no browser policy can read or write these tables. Only the Edge Function uses its server-side key to access them. The function has a configured origin allowlist, while authorization remains enforced by session validation rather than CORS.

### Data flow

1. The page starts with the editor hidden and shows the phrase gate. No CV data is embedded in the page.
2. A successful phrase check returns a session token. The app loads the single remote document.
3. If no remote document exists, the app offers the current device's saved local CV as the initial document. If neither local data nor a remote document exists, the user can import a JSON backup or start a blank CV.
4. Each edit saves to local storage immediately and queues a debounced remote save. The UI shows local, syncing, synced, offline, or conflict status.
5. A save carries the revision last loaded. If another device has already saved a newer revision, the function rejects the stale write; the app keeps the local draft and offers to load the remote version or export the local draft.
6. Other devices use the same phrase to obtain their own session and load the remote document.

## Editing and preview experience

The editor is divided into these seven steps:

1. **Basics:** name, title, contact details, links, and summary.
2. **Experience**
3. **Education**
4. **Projects:** editable heading, defaulting to “Highlighted Projects.”
5. **Skills**
6. **Certifications:** editable heading.
7. **References**

The side rail shows the current step and lets the user revisit any step. Back and Continue controls move through the same sequence; users are not blocked by incomplete fields. On narrow screens, the rail collapses to compact step navigation.

The Form / Preview control remains available at the top. Form shows one editing step at a time. Preview hides the form and fills the workspace with the existing A4 document renderer, page navigation, and Print / Save PDF. Returning to Form restores the last selected step. The resume stylesheet and pagination algorithm remain unchanged.

The Projects and Certifications heading values are part of the CV document, so they persist remotely and are included in JSON backups. All other section headings stay fixed.

## Migration, backup, and public sharing

Before replacing the current app, the user should export a JSON backup from the current version. On the same browser origin, the current `cv_data` local draft is loaded after sign-in and automatically uploaded as the first remote baseline when no remote document exists. Other devices then load that baseline. JSON import remains available after authentication for recovery or first-device migration.

The static `scripts/data.js` contains a safe fallback structure. On the original browser, the existing local CV is kept and seeded remotely on first sign-in; the private CV content is not copied into the public app bundle. The share-link action is removed because it exposes CV contents to anyone holding the link and conflicts with “only me” access. JSON export remains the explicit offline backup path.

This work removes CV content from the current deployed source. It does not rewrite old Git commits; if prior revisions are publicly accessible, they may still contain the current CV data.

## Error handling and boundaries

- Wrong phrase, expired session, or revoked session keeps the editor locked and shows a generic message.
- A remote outage leaves the local draft available after unlock and marks it offline; saves retry when connectivity returns.
- A revision conflict never silently overwrites the newer remote document.
- The passphrase grants access to anyone who knows it; it does not prove a named identity. Use a fresh, high-entropy phrase and keep it out of source control and chat.
- AI provider settings and keys remain local and are not part of the remote CV document.

## Setup and acceptance criteria

Setup requires a Supabase project, project URL and publishable key in app configuration, deployment of the Edge Function and SQL schema, and a fresh `CV_GATE_PASSPHRASE` plus `CV_SESSION_SECRET` configured directly in Supabase secrets. Live remote behavior cannot be enabled until those project values and secrets are configured.

The implementation is accepted when:

- the editor and CV data stay unavailable until phrase authentication succeeds;
- direct browser requests cannot read or write the document table;
- a new device loads the same CV after entering the phrase;
- edits save locally immediately and sync remotely, with offline and conflict states visible;
- Projects and Certifications titles persist through reload, remote sync, JSON export, and JSON import;
- the selected side-rail flow and Form / Preview full-screen toggle work on desktop and narrow screens;
- the existing CV layout, pagination, and print output are preserved;
- no personal CV content or passphrase appears in static source files.

## References

- [Supabase Edge Function secrets](https://supabase.com/docs/guides/functions/secrets)
- [Supabase API key guidance](https://supabase.com/docs/guides/getting-started/api-keys)
- [Supabase Edge Function security](https://supabase.com/docs/guides/functions/auth)
