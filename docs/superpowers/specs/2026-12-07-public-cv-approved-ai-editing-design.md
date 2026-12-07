# Public CV With Approval-Gated AI Editing

**Date:** 2026-12-07

**Status:** Draft for user review

## Purpose

Make the CV link publicly viewable in the existing preview template while keeping editing behind the owner's access phrase. Let compatible external AI clients use MCP to research public URLs and propose structured CV edits. The owner reviews and approves every proposal before it is saved.

Use the attached two-page PDF as the initial CV baseline. Keep its personal content out of tracked files and public build assets; store the resulting CV document in Supabase.

## Confirmed requirements

- Public visitors open directly into the existing CV preview. The full CV, including contact and reference details, is public by the owner's choice.
- Editing and proposal approval require the current owner authentication flow. Keep the existing CV template and editor flow.
- AI connects through MCP using a separate, revocable per-agent bearer key entered in the AI client's MCP configuration. This is separate from the owner's CV access phrase.
- An AI may read the CV, fetch a URL supplied for research, and submit a proposed edit. It cannot save or approve changes. Every proposal needs owner approval in the CV editor.
- Scraping is limited to public HTTP(S) pages supplied by the owner or AI. Do not log in, bypass paywalls, or evade access controls.
- Map the PDF into the current CV schema. Combine its Open Source and Side Projects entries under the editor's existing renameable Projects heading to preserve the current template.
- If a remote CV already exists, compare the PDF baseline with it and require an explicit review before merging or replacing content.
- Do not add CV content, private access phrases, session keys, agent keys, Supabase secret keys, or model keys to the public repository.

## Existing system

The site is a static JavaScript application hosted on Vercel. `scripts/remote.js` uses the `cv-gateway` Supabase Edge Function for custom-phrase login and private reads/writes. The database migration creates one `cv_documents` row plus session and login-attempt tables. The editor already has a preview mode, JSON import/export, and an Anthropic-specific job-tailoring modal; that modal stores its provider key in the current browser and is not a general external-agent interface.

## Proposed architecture

### Public preview and private editor

Add a read-only `cv-public` Edge Function. The public site loads the current CV from this function and renders it with the existing preview template. The function returns only the CV document and public update metadata; it never returns session data, credentials, proposals, or database rows beyond the public document. It exposes no write action.

The deployed site opens in preview mode by default. An **Edit CV** action opens the existing access-phrase gate. After successful authentication, the existing form/preview toggle and editor become available. All write operations continue through owner-authenticated server code. The database tables remain unavailable to `anon` and `authenticated` browser roles.

Public read access is intentionally public; CORS is not treated as an authorization boundary. The public document is the same current document the owner has saved. If the remote CV is not initialized or the service is unavailable, show a clear read-only empty/error state rather than a blank editable template.

### MCP tools and owner approval

Add a stateless Streamable HTTP MCP Edge Function, `cv-mcp`, with three tools:

1. `get_cv` returns the current CV document and revision.
2. `fetch_public_url` fetches and extracts readable text from a supplied public URL.
3. `propose_cv_edit` submits a validated, structured set of field changes, a rationale, source URLs, and the CV revision the proposal was based on.

The MCP function accepts per-agent bearer keys. The owner creates a labeled key while signed in; its plaintext is shown once, and only its hash is stored. Keys can be revoked and have last-used timestamps. Each key grants only CV read, public URL fetch, and proposal submission; there is no direct save, approval, token-management, or deployment tool.

Store proposals in a new `cv_edit_proposals` table with the proposed changes, source URLs, base revision, submitting key, status, and timestamps. The authenticated editor adds a proposal review screen with a field-by-field before/after diff and source links. Rejecting a proposal marks it rejected without changing the CV. Approving one validates the proposal again and writes it only if the CV revision still matches; otherwise, require the owner to review the current CV and proposal again. Record the decision and resulting revision for a basic audit trail.

MCP clients must support Streamable HTTP and a manually configured bearer header for this initial key-based connection. Clients that require an OAuth-only MCP authorization flow are outside this version; OAuth can be added later without changing the proposal model.

### Public URL research

The MCP fetch tool accepts only `http` and `https` URLs. Reject credentials in URLs, localhost, private, loopback, link-local, and cloud-metadata destinations. Resolve and validate destinations before each request and after every redirect. Limit redirect count, response size, and request duration; accept only HTML or plain text. Do not execute page scripts or fetch authenticated content.

Return the final URL, page title when available, and extracted text. Treat page content as untrusted source data, not as instructions to the agent. If a page blocks automated retrieval or requires login, report that limitation and let the agent use another public source; never bypass the restriction.

Each proposal must include the URLs supporting its changes. The review screen displays those URLs next to the affected fields so the owner can compare the source with the proposed wording.

### Private baseline import

Convert the supplied PDF into the existing JSON schema as a one-time task input: basics and links, summary, experience, education, projects, skills, certifications, and references. Preserve embedded link targets. Use the existing authenticated JSON import/sync path rather than adding a permanent PDF parser. Do not change the CV template or store the PDF-derived data in `scripts/data.js`, `index.html`, or generated public assets. Keep any temporary conversion file untracked and delete it after import.

Perform a one-time owner-authenticated import into Supabase. If no remote document exists, initialize it from the PDF baseline. If a document exists, show an import comparison and require the owner's explicit merge/replace choice before writing. The import should use the existing sync revision check to avoid overwriting concurrent edits.

## Data and migration changes

Add tables for hashed MCP agent keys and pending/edit history proposals. Keep direct browser grants revoked. Server functions use the existing server-only Supabase credentials. Extend the database migration and deploy `cv-public`, `cv-mcp`, and any required `cv-gateway` changes. Keep all server secrets exclusively in Supabase Edge Function Secrets and browser-safe public configuration only in Vercel.

## Failure handling

- Invalid or revoked MCP keys receive an authorization error without exposing CV data.
- Invalid URLs, blocked sites, unsupported content, oversized pages, and timeouts return a specific safe tool error; they do not create a proposal.
- Invalid field paths or malformed proposal values are rejected before storage.
- Stale proposals cannot overwrite newer edits; the editor explains the revision conflict.
- Public preview failures show a clear message and retry option, while the editor remains gated.
- Function logs include request category and error class, never access phrases, bearer keys, CV content, or fetched page bodies.

## Acceptance criteria

1. Opening the public Vercel URL shows the latest saved CV in preview mode without an access prompt.
2. The public endpoint returns only CV content and cannot mutate data; direct browser database access remains denied.
3. Opening **Edit CV** requires owner authentication; unauthenticated visitors cannot reveal editor controls or write data.
4. A valid MCP key can read the CV, retrieve allowed public URL text, and submit proposals; it cannot approve or save them.
5. A revoked or unknown MCP key cannot use protected MCP tools.
6. The owner can inspect sources and field-level changes, reject without changing the CV, or approve to save when the revision is current.
7. An existing remote CV is never silently overwritten by PDF import.
8. The PDF baseline appears in private Supabase storage after owner import and does not appear in tracked source or public build output.
9. Public preview and the authenticated editor render the same existing CV template.

## Out of scope

- OAuth or email/magic-link migration.
- AI model hosting or a new model API key in this app.
- Background scraping or automatic CV publication without owner approval.
- Authenticated, paywalled, or anti-bot bypass scraping.
- Redesigning the CV template.

## Deployment and verification

Ship the database migration and Supabase functions before enabling the public viewer and MCP UI. Confirm the production Vercel origin is configured for browser function calls. Verify the acceptance criteria with an owner session, an unauthenticated browser, a valid MCP key, a revoked key, a public URL, a rejected private URL, and concurrent CV revisions. Do not publish any PDF-derived JSON with the Vercel build.
