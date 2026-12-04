# Private Remote CV and Guided Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Make the user's single CV available across devices behind a phrase gate, while preserving its current document and print design and adding the selected guided editor.

**Architecture:** Keep the app static and use a small browser `fetch` client for one Supabase Edge Function. The function validates the phrase and per-browser session token, then is the only path to a private Postgres document table. The app keeps immediate local saves, adds revision-aware remote saves, and presents the form as a side-rail stepper with a separate full-screen preview.

**Tech Stack:** Existing HTML, CSS, and vanilla JavaScript; Supabase Edge Functions on Deno; Supabase Postgres SQL; browser `fetch`.

**Spec:** [docs/superpowers/specs/2026-12-04-private-remote-cv-editor-design.md](../specs/2026-12-04-private-remote-cv-editor-design.md)

## Global Constraints

- Keep `styles/resume.css`, A4 dimensions, pagination, and print layout unchanged.
- Never put the passphrase, session-signing secret, or Supabase secret key in browser code or Git.
- The Edge Function is the only code path to CV tables; direct `anon` and `authenticated` table grants are revoked.
- Do not ship personal CV content in static HTML or JavaScript.
- Remove public share links because they bypass the phrase gate; retain JSON import and export.
- Do not rewrite Git history; the plan removes personal data from the current source and future deploys only.
- Keep AI provider keys local and outside the remote CV document.
- Do not add or run tests unless the user asks to test or verify the implementation.

## Review Focus

These five cases need careful code review. Automated tests are not planned under the current instruction not to add or run tests without a request.

1. Missing or malformed project configuration must leave the editor locked and show a useful setup error.
2. Wrong, expired, or revoked session tokens must never return CV data.
3. A first login with no remote document must preserve an existing local CV and must not replace it with a blank document.
4. Offline saves and stale revisions from another device must preserve the local draft and avoid silent overwrite.
5. Old JSON backups without section-title fields and descriptions containing formatted text must load with defaults while retaining current escaping behavior.

---

### Task 1: Private Supabase gateway and tables

**Files:**
- Create: `supabase/config.toml`
- Create: `supabase/migrations/20261204000100_create_cv_gateway_tables.sql`
- Create: `supabase/functions/cv-gateway/index.ts`
- Create: `supabase/README.md`

**Interfaces:**
- Consumes: `CV_GATE_PASSPHRASE`, `CV_SESSION_SECRET`, `SUPABASE_URL`, and the Supabase secret key from the Edge Function environment.
- Produces: `POST /functions/v1/cv-gateway` with the actions below. Non-login actions accept the opaque per-browser token as `Authorization: Bearer <token>`.

```ts
type CvDocument = {
  version: 1;
  resume: Record<string, unknown>; // Full existing D model plus sectionTitles.
  density: "normal" | "compact" | "relaxed";
};

type GatewayRequest =
  | { action: "login"; passphrase: string }
  | { action: "load" }
  | { action: "save"; document: CvDocument; expectedRevision: number }
  | { action: "logout" };
```

- `login` returns `{ token: string, expiresAt: string }` only on success.
- `load` returns `{ document: CvDocument, revision: number, updatedAt: string }`, or `{ document: null }` when no remote CV exists.
- `save` returns the new revision and timestamp; a stale `expectedRevision` returns HTTP 409 with the current revision and timestamp.
- `logout` revokes the presented token.

- [x] **Step 1: Create the private table migration**

Create `cv_documents` with a single allowed row (`id = 1`), JSONB document, integer revision, and `updated_at`. Create `cv_sessions` with a token hash, expiry, revocation time, and creation time. Create `cv_login_attempts` with a keyed IP hash, failure window, count, and lockout time. Enable RLS on all three tables, revoke table privileges from `anon` and `authenticated`, and add no browser policies.

```sql
create table public.cv_documents (
  id smallint primary key check (id = 1),
  document jsonb not null,
  revision bigint not null default 1,
  updated_at timestamptz not null default now()
);

create table public.cv_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.cv_login_attempts (
  ip_hash text primary key,
  window_started_at timestamptz not null,
  failed_count integer not null default 0,
  locked_until timestamptz
);

alter table public.cv_documents enable row level security;
alter table public.cv_sessions enable row level security;
alter table public.cv_login_attempts enable row level security;
revoke all on public.cv_documents, public.cv_sessions, public.cv_login_attempts
  from anon, authenticated;
```

- [x] **Step 2: Implement the Edge Function action dispatcher**

In `index.ts`, validate the HTTP method, `CV_ALLOWED_ORIGINS`, JSON shape, and a maximum serialized document size of 512 KiB. Handle `OPTIONS` for the configured site and local development origins with `Access-Control-Allow-Headers: authorization, apikey, content-type`. Use `verify_jwt = false` for this function because the app uses a custom phrase session; verify that session in the handler for every action except `login`.

- [x] **Step 3: Implement phrase login and session lifecycle**

Compare the entered phrase to `CV_GATE_PASSPHRASE` without logging either value. Throttle after five failed attempts from the same client IP within 15 minutes. On success, generate a 256-bit random token, store only its SHA-256 hash in `cv_sessions`, and set its expiry to 30 days. For each later request, hash the presented token and require an unexpired, non-revoked row. `logout` sets `revoked_at` and returns success. Store `CV_SESSION_SECRET` only in Supabase secrets for keyed IP hashing.

- [x] **Step 4: Implement private load and revision-aware save**

Use the server-side Supabase secret key only inside the function. `load` reads row `id = 1`. The first `save` inserts it at revision 1. Later saves update only when `revision = expectedRevision`, increment revision, and update the timestamp. If no row was updated, return HTTP 409 instead of overwriting newer content.

- [x] **Step 5: Add function config and project setup instructions**

Set `verify_jwt = false` only for `cv-gateway`. In `supabase/README.md`, document applying the migration, setting `CV_GATE_PASSPHRASE`, `CV_SESSION_SECRET`, and the allowed site origins directly in Function configuration, deploying the function, and entering the project URL and publishable key in the browser config. State that a fresh high-entropy phrase is required; never copy the phrase from chat into the repository.

**Deliverable:** A private, revision-aware Supabase API with no direct browser database access.

### Task 2: Browser gateway client and configuration

**Files:**
- Create: `scripts/supabase-config.js`
- Create: `scripts/remote.js`
- Modify: `index.html`

**Interfaces:**
- Consumes: Task 1's `POST /functions/v1/cv-gateway` contract.
- Produces: `window.CVRemote.login(passphrase)`, `load()`, `save(document, expectedRevision)`, `logout()`, `queueSave(document)`, `onStatus(callback)`, and `hasSession()`.

- [x] **Step 1: Add public project configuration**

Create `scripts/supabase-config.js` with only the public project URL and publishable key. Empty values are a valid unconfigured state. Do not add any Edge Function secret or passphrase.

```js
window.CV_SUPABASE_CONFIG = {
  url: "",
  publishableKey: ""
};
```

- [x] **Step 2: Add the small fetch wrapper**

Create `scripts/remote.js`. Send `Content-Type: application/json` and the public key as `apikey`. Add the custom session as a Bearer token only for non-login actions. Parse JSON errors into a useful status, retain HTTP 409 as a conflict, and do not log tokens or request bodies.

- [x] **Step 3: Implement the `CVRemote` methods**

`login(passphrase)` sends the phrase, stores the returned token and `expiresAt` in local storage, and clears the input value. `load()` sends the token and returns `null` for an empty remote account. `save(document, expectedRevision)` sends the document and expected revision. `logout()` calls the function, then clears the local token even if the network is unavailable. `hasSession()` requires a stored token whose local expiry has not passed. `onStatus(callback)` registers a listener for `local`, `saving`, `synced`, `offline`, and `conflict` states.

- [x] **Step 4: Implement debounced save queue**

`queueSave(document)` waits 1 second after the latest edit, serializes one save at a time, and sends the newest document after an in-flight save finishes. Do not retry a 409 automatically. On connectivity return, retry an offline document using its last acknowledged revision.

- [x] **Step 5: Load the config and client in `index.html`**

Load `scripts/supabase-config.js` and `scripts/remote.js` before `scripts/app.js`. Keep the app build-free and do not add a front-end package dependency.

**Deliverable:** A browser client that can authenticate, load, save, report sync state, and revoke sessions through the function only.

### Task 3: Private app bootstrap, migration, section titles, and backups

**Files:**
- Modify: `scripts/data.js`
- Modify: `scripts/app.js`
- Modify: `scripts/render.js`
- Modify: `scripts/sync.js`
- Modify: `scripts/editor.js`
- Modify: `index.html`

**Interfaces:**
- Consumes: `CVRemote` from Task 2 and the existing `D` content model.
- Produces: an authenticated bootstrap that initializes the editor only after unlock; a CV document with `sectionTitles.projects` and `sectionTitles.certs`; local-first saves; import/export without public sharing.

- [x] **Step 1: Keep the current local CV as the first remote baseline**

Keep personal CV values out of public static source. Define a safe `createDefaultResume()` fallback and initialize `var D = createDefaultResume()` so both existing script references and `window.D` use the same object. After authentication, load the existing browser's `localStorage.cv_data` draft; when the remote account has no row, seed that current CV automatically as the initial remote baseline. Preserve JSON import for devices without the existing local draft. Add:

```js
sectionTitles: {
  projects: "Highlighted Projects",
  certs: "Certifications"
}
```

Change the HTML `<title>` to a generic product title so it no longer publishes the CV owner's name.

- [x] **Step 2: Gate bootstrap and editor initialization**

In `app.js`, remove the immediate unauthenticated `init()` call. At startup, hide `#app`, show the passphrase gate, and call `CVRemote.load()` only when a stored session exists. After a successful login or session restore, load the remote document before calling `init()`. If a locally unexpired session exists but the network is unavailable, initialize the saved local draft in offline mode. A server rejection for an expired or revoked session clears the token and re-locks the editor. Add a Sign out action that revokes the server session when online, clears the local token, hides the editor, and clears the rendered CV from the DOM.

- [x] **Step 3: Migrate local data only when the remote document is empty**

When `load()` returns no document, inspect `localStorage.cv_data`. Treat it as meaningful when any profile field is non-empty or any links, jobs, education, projects, skills, certifications, or references exist. Automatically upload that current local CV as the initial remote baseline. If no local CV exists, allow JSON import or create a genuinely new blank CV. Do not create an empty remote row during bootstrap. When a remote document exists, load it as the active version.

- [x] **Step 4: Keep local saves immediate and queue remote saves**

Update `render.js` `save()` to persist `D` locally under `cv_data` and the current density under `cv_density`, then call `CVRemote.queueSave({version:1,resume:D,density})` only after authentication. The same wrapper is the remote document so density settings follow the user across devices. Display local, saving, synced, offline, and conflict status. On a 409 conflict, keep the local draft and offer to reload the remote version or export the local draft; never overwrite silently.

- [x] **Step 5: Add editable Projects and Certifications titles**

Add labeled text inputs for the two headings, backed by `D.sectionTitles.projects` and `D.sectionTitles.certs`. Escape values before rendering them in the CV. Leave Summary, Experience, Education, Skills, and References headings fixed. The Projects value starts at “Highlighted Projects.”

- [x] **Step 6: Update JSON backup compatibility**

Keep the existing JSON import/export workflow in `sync.js`. Export the whole `D` document, including `sectionTitles`. On import, default missing `sectionTitles.projects` and `sectionTitles.certs` so existing backups still load. After import, reinitialize the editor and queue a remote save only if a session is active.

- [x] **Step 7: Make reset update the remote document**

Keep the existing confirmation prompt in `resetTemplate()`. After confirmation, replace the current document with the blank starter model, reset density to `normal`, render it, and queue a save with the current remote revision. Do not remove only local storage and reload, because that would immediately load the old remote CV again.

- [x] **Step 8: Remove public-key sync and URL sharing**

Remove Sync Key, custom endpoint, local cloud-cache, `copyShareableLink`, and `checkUrlState` controls and code. Keep JSON import/export. Old `#state=` URLs no longer load CV content.

**Deliverable:** No personal CV content in shipped source; one authenticated remote document with safe local migration and compatible JSON backups.

### Task 4: Side-rail stepper and full-screen Form / Preview modes

**Files:**
- Modify: `index.html`
- Modify: `scripts/app.js`
- Modify: `scripts/editor.js`
- Modify: `styles/app.css`
- Do not modify: `styles/resume.css`

**Interfaces:**
- Consumes: authenticated app state and existing form builders from Tasks 2 and 3.
- Produces: `setStep(stepId)` for the seven form groups and a two-state Form / Preview slider; existing `render()` and A4 output stay intact.

- [x] **Step 1: Put existing form controls into seven step panels**

Move the existing controls without changing their field IDs or builder targets: Basics (`f-name`, `f-title`, `f-phone`, `f-email`, `f-location`, links, and `f-summary`), Experience (`jobs-wrap`), Education (`edu-wrap`), Projects (`proj-wrap`), Skills (`f-skills`), Certifications (`cert-wrap`), and References (`refs-wrap`). Keep all existing CV fields and add/remove controls.

- [x] **Step 2: Add the side rail and step state**

Add seven buttons in the side rail and `setStep(stepId)` in `app.js`. Each button selects one panel, updates `aria-current`, and moves focus to its heading. Back and Continue buttons move in sequence without blocking on blank fields; the side rail can revisit any step.

- [x] **Step 3: Replace the three-mode control with the Form / Preview slider**

Remove Split from `#viewModeToggle`. Add a keyboard-accessible two-state Form / Preview control in the app header. Form mode shows the rail and current step. Preview mode hides the form and uses the entire workspace. Toggling back to Form restores the last step.

- [x] **Step 4: Add full-screen preview controls without changing the document renderer**

Keep the current density selector, page count, A4 badge, `#cv`, and print action. Add Previous / Next page controls that navigate `#cv .cv-page` elements with `scrollIntoView()` and update the current-page label. Do not alter pagination calculations, document markup, page dimensions, typography, or print CSS.

- [x] **Step 5: Add responsive step navigation and accessibility states**

At narrow widths, replace the desktop rail with a compact native `<select>` listing the seven steps. Preserve visible focus, a descriptive label, selected-step state, and reduced-motion behavior. Keep the Form / Preview control available in both modes.

**Deliverable:** A full-screen, seven-step editor and full-screen A4 preview using the selected side-rail layout and unchanged CV template.


## Implementation status

All four implementation tasks are complete in the current development checkout. The app preserves the existing browser's auto-saved cv_data and uploads it as the first remote baseline after phrase sign-in when Supabase has no document. The app is not connected to a live Supabase project yet: the public URL/key are intentionally blank, and the project ref plus server secrets must be configured before deployment.
