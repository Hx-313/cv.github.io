# Public CV and Approval-Gated AI Editing Implementation Plan

> **For agentic workers:** Execute inline with superpowers:executing-plans, following this plan task by task.

**Goal:** Publish the current CV as a read-only preview, keep editing owner-authenticated, let MCP-compatible AI agents research public URLs and submit edits for owner approval, and import the supplied PDF as private Supabase data.

**Architecture:** Keep the static Vercel app and current CV template. Add a public-only Supabase Edge Function for preview and a stateless Streamable HTTP MCP Edge Function protected by revocable per-agent bearer keys. Store keys as hashes and proposals in private Postgres tables; only the owner session may approve and commit a proposal using the existing revision check.

**Tech Stack:** Vanilla JavaScript/HTML/CSS, Supabase Edge Functions (Deno/TypeScript), Supabase Postgres migrations, Vercel static build, MCP Streamable HTTP.

**Spec:** `docs/superpowers/specs/2026-12-07-public-cv-approved-ai-editing-design.md`

## Global Constraints

- Public preview intentionally contains the complete CV, including contact and reference details.
- Keep the current CV template unchanged; public visitors open in preview mode and the owner unlocks editing with the existing access phrase.
- Keep PDF-derived CV data, access phrases, session keys, agent keys, Supabase secret keys, and model keys out of tracked source and public build output.
- MCP keys can read, fetch public URLs, and submit proposals; they cannot approve or save.
- Every AI proposal requires owner approval and must not overwrite a newer CV revision.
- Fetch only public HTTP(S) pages; reject private/local destinations and redirects, do not authenticate or bypass access controls, and treat fetched text as untrusted.
- Do not add or run automated tests; use the listed manual acceptance checks and build/syntax checks only.

## Review Focus

1. Public data projection — the public endpoint returns only the intended CV document and metadata, while direct database access and edit actions remain denied.
2. Token boundary — invalid, revoked, malformed, and read-only agent credentials cannot approve or save proposals.
3. URL boundary — loopback, private IPv4/IPv6, credentialed URLs, and redirects to private addresses are rejected before fetch.
4. Proposal validation — unknown field paths, malformed values, oversized requests, and missing source URLs are rejected without creating pending records.
5. Revision conflict — a proposal based on an old revision cannot replace a newer CV.

## File Map

- `supabase/migrations/20261207000100_cv_public_ai.sql` — private agent-key/proposal tables, grants, RLS, and atomic proposal approval RPC.
- `supabase/functions/cv-public/index.ts` — unauthenticated read-only CV projection for the public preview.
- `supabase/functions/_shared/public-cv.ts` — public CV field allowlist and projection.
- `supabase/functions/cv-mcp/index.ts` — MCP transport, key verification, URL fetching, and proposal submission.
- `supabase/functions/cv-gateway/index.ts` — owner-authenticated key management, proposal listing/review, and proposal commit coordination.
- `supabase/config.toml` — disable Supabase's default JWT check only for custom-authenticated `cv-mcp` and `cv-public` functions.
- `scripts/remote.js` — browser calls for public load and authenticated owner actions.
- `scripts/agents.js` — owner-only key management and proposal review UI.
- `scripts/app.js` — public preview boot, edit gate transitions, proposal review, key settings, and safe sign-out behavior.
- `index.html` — public/edit actions and owner-only agent/proposal controls without changing the CV page template.
- `styles/app.css` — styles for public loading/error states, key management, and proposal comparison.
- `scripts/helpers.js` — escape attribute quotes in rendered markdown links.
- `favicon.svg` — app favicon copied to the static deployment.
- `supabase/README.md` — database/function deployment, MCP client key setup, and private baseline import.
- `.gitignore` — ignore the temporary private baseline conversion file.
- `tmp/private-cv-baseline.json` — temporary PDF conversion payload for one-time import; never stage or deploy it, then delete it.

## Interfaces

### Public load

`GET /functions/v1/cv-public` returns `{ document, revision, updatedAt }` and has no mutation route. An absent document returns `{ document: null }`.

### Owner gateway actions

- `create_agent_key({ label })` returns `{ id, label, token }` once; stores only the token hash.
- `list_agent_keys()` returns IDs, labels, created/last-used/revoked timestamps, never token material.
- `revoke_agent_key({ id })` is idempotent for the owner session.
- `list_proposals()` returns pending proposals and their source metadata.
- `review_proposal({ id, decision })` accepts only `approve` or `reject`; approval checks the proposal base revision before writing.

### MCP tools

The endpoint URL is `/functions/v1/cv-mcp/mcp`.

- `get_cv()` returns the document and revision.
- `fetch_public_url({ url })` returns `{ finalUrl, title, text }` after URL checks and extraction.
- `propose_cv_edit({ baseRevision, rationale, sources, changes })` stores a pending proposal and returns its ID/status. `changes` is a list of `{ path, value, sourceUrl }` entries restricted to the existing resume schema.

## Tasks

### Task 1: Add private agent and proposal storage

**Files:** Create `supabase/migrations/20261207000100_cv_public_ai.sql`.

- [x] Create `cv_agent_keys` with UUID ID, label, unique token hash, created/last-used/revoked timestamps.
- [x] Create `cv_edit_proposals` with UUID ID, agent-key reference, base revision, JSON changes, source URLs, rationale, status constrained to pending/approved/rejected/stale, timestamps, and resulting revision.
- [x] Enable RLS and revoke all browser-role table grants; grant server-side access only to `service_role`.
- [x] Add `approve_cv_edit_proposal` as a `SECURITY DEFINER` transaction with a fixed search path. It locks the single CV row and pending proposal, rejects a stale base revision, applies the validated full document, increments revision, and marks the proposal approved atomically.
- [x] Add SQL comments describing the service-role-only boundary and approval transaction.
- [x] Manually inspect the migration; it has no drop/truncate statements.

### Task 2: Serve public preview while keeping editor locked

**Files:** Create `supabase/functions/cv-public/index.ts`; modify `supabase/config.toml`, `scripts/remote.js`, `scripts/app.js`, `index.html`, and `styles/app.css`.

- [x] Implement only `GET` and `OPTIONS` in `cv-public`; use the server-only Supabase client to read row `id = 1`, return an explicit CV field projection and revision metadata, set `Cache-Control: no-store`, and use wildcard CORS because this data is intentionally public and no credentials are sent.
- [x] Set `verify_jwt = false` only for the public function; ensure the public handler has no write action and never uses browser credentials.
- [x] Add `CVPublic.load()` to fetch the public projection using the existing public Supabase configuration.
- [x] Add an initial public loading/error state. On success, render the remote document with existing `replaceDocument`, hide the form, and set view mode to preview.
- [x] Add **Edit CV**; it opens the existing access-phrase gate. Successful owner login loads the remote document and enables the editor.
- [x] Change sign-out and session expiry to return to public preview, not blank data or an exposed editor.
- [x] Hide editor-only form panels, density editing, import/export, AI tailoring, reset, and sync controls in public mode while preserving the existing rendered CV output and print option.
- [ ] Manually verify anonymous load, refresh, disabled editing controls, owner unlock, and return to read-only preview after sign-out.

### Task 3: Add a protected MCP endpoint

**Files:** Create `supabase/functions/cv-mcp/index.ts`; modify `supabase/config.toml` and the migration from Task 1 only if schema changes are required.

- [x] Implement stateless Streamable HTTP with `McpServer` and `StreamableHttpTransport` from `npm:mcp-lite@0.8.2`, plus Zod `4.1.12` tool schemas; handle protocol initialization, tool listing/calls, OPTIONS, and required Accept/content headers at `/functions/v1/cv-mcp/mcp`.
- [x] Set `verify_jwt = false` for this function and authenticate every protected MCP request using a 256-bit bearer key hash lookup in `cv_agent_keys`; reject revoked/unknown keys before reading CV data.
- [x] Implement `get_cv` with document and revision, `fetch_public_url` with the bounded retrieval rules below, and `propose_cv_edit` with path/type/size/source validation.
- [x] Generate each agent key with 32 cryptographically random bytes, return the encoded token once from the owner gateway, store only SHA-256 hash, and update last-used time on successful MCP calls.
- [x] Reject schema paths outside `name`, `title`, `phone`, `email`, `location`, `links`, `summary`, `jobs`, `edu`, `projects`, `skills`, `certs`, `refs`, and editable `sectionTitles` fields.
- [x] For public URL fetching, allow only `http:`/`https:`, reject URL credentials and private/local/reserved IP destinations, revalidate every redirect, cap redirects at 3, response body at 512 KiB, and duration at 10 seconds, and accept only `text/html` or `text/plain`.
- [x] Strip scripts/styles/markup from HTML without executing page code; return bounded plain text with the final URL and title. Do not fetch authenticated or paywalled pages.
- [ ] Manually inspect the unauthenticated response, bad/revoked token response, one allowed public URL, a loopback/private URL, an oversized response, and proposal rejection for invalid paths.

### Task 4: Add owner key management and proposal approval UI

**Files:** Modify `supabase/functions/cv-gateway/index.ts`, `scripts/remote.js`, `scripts/app.js`, `index.html`, and `styles/app.css`.

- [x] Add owner-session-only gateway actions for creating/listing/revoking keys, listing proposals, and approving/rejecting proposals. Continue using `requireSession`; MCP keys must never call these actions.
- [x] On key creation, validate a short label, generate token server-side, store hash only, and return token once. Do not persist token in localStorage, logs, or the DOM after the one-time copy panel is closed.
- [x] Add an owner-only **AI connections** panel with MCP URL, key creation/copy-once, labels, last-used time, and revoke control. Explain that the external client must support MCP Streamable HTTP and a manually configured bearer key.
- [x] Add an owner-only **AI proposals** list with source URLs, rationale, base revision, and per-field before/after values.
- [x] Reject a proposal without changing the CV. Approve only through owner gateway action and atomic database RPC; stale proposals are marked stale and cannot be approved.
- [x] After successful approval, load the committed document into the editor and preview; show result status only in the owner UI.
- [ ] Manually verify valid/revoked key controls, proposal reject, proposal approve, stale-revision conflict, and that anonymous users cannot see owner controls.

### Task 5: Prepare and import the PDF baseline privately

**Files:** Modify `.gitignore` and `supabase/README.md`; create temporary `tmp/private-cv-baseline.json`.

- [x] Convert the provided Markdown baseline into the current version-1 JSON shape, preserving profile/package links and template structure; combine Open Source packages and Side Projects under the renameable Projects section.
- [x] Add `tmp/private-cv-baseline.json` to `.gitignore` before creating it.
- [x] Keep the JSON outside tracked source and public output. The build copies only `index.html`, `scripts`, `styles`, and the favicon; it does not copy the `tmp` directory.
- [ ] Sign in to the deployed editor and inspect whether the remote CV row is empty. If empty, import the JSON through the existing authenticated JSON import and confirm it syncs. If non-empty, export a backup and compare before choosing merge or replace; never overwrite silently.
- [ ] Confirm the imported baseline is present through public preview and editor after refresh, then delete the temporary JSON file.
- [x] Document the public endpoint, MCP URL, MCP key workflow, tool permissions, URL restrictions, and deployment commands without including key values or CV content.

### Task 6: Deployment and manual acceptance

**Files:** `supabase/README.md` and project deployment settings described there.

- [ ] Run the static site build with local `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` supplied through the existing ignored local config or environment; confirm no PDF baseline or agent key appears in `dist`.
- [x] Deploy additive migration remotely, then deploy `cv-public`, `cv-mcp`, and updated `cv-gateway` from the feature branch. (2026-12-08: migration already applied, `db push --dry-run` reports up to date; all three functions redeployed from `codex/private-remote-cv`.)
- [ ] Manually walk the acceptance criteria in the spec using an anonymous browser, owner login, one valid MCP key, one revoked key, public and blocked URLs, and a stale proposal.
- [ ] Inspect `git status` and deployment output to confirm only intended source/docs changed and no private baseline artifact is staged or built.

## Execution Notes

- Do not commit the temporary PDF-derived JSON. Keep commits free of co-author trailers.
- If any implementation detail changes the approved behavior, record the reason in this plan before continuing.
- No automated tests are added or run in this plan; all listed checks are manual and build/syntax focused.
- Review fixes (no behavior change to the approved design): `save()` and Ctrl+S are no-ops in public mode so the read-only preview cannot overwrite the owner's local draft; rendering the public CV preserves the owner's local density preference; the proposal panel distinguishes a stale-revision 409 from an already-reviewed 409.
- Live smoke check (2026-12-08, after redeploy): `cv-public` GET 200 with the projected CV at revision 1 and POST 405; `cv-mcp` returns 401 for missing, unknown, and malformed bearer keys; `cv-gateway` returns 403 for an unlisted origin; with the publishable key, PostgREST denies `cv_documents`, `cv_sessions`, `cv_login_attempts`, `cv_agent_keys`, `cv_edit_proposals`, and the `approve_cv_edit_proposal` RPC (42501). The pinned HTTP fetcher's `http-parser-js@0.5.10` callback semantics were checked against its source. Owner-session flows (key creation, approve/reject, stale proposal) still need a manual pass by the owner.
- Build check (2026-12-08): `node --check` passes for all browser scripts; `scripts/build-site.mjs` output contains only the app, scripts, styles, and favicon, with no baseline JSON or key material. Edge Function TypeScript was not type-checked locally (no Deno installed).
