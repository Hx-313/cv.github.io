# Supabase setup

This static app keeps the current CV template. Everyone can read the published CV; only the owner can edit it with the access phrase. The public preview includes the full CV document, including contact and reference details. The browser never receives a Supabase server key.

The app uses three Edge Functions:

- `cv-public` serves a read-only public projection of the latest CV.
- `cv-gateway` authenticates the owner, syncs CV data, and manages AI keys and proposals.
- `cv-mcp` provides read-only and proposal-only tools to AI clients authenticated with revocable bearer keys.

AI tools cannot save or approve changes. The owner reviews each proposal in **AI connections** inside the editor. Approvals are applied atomically only if the CV has not changed since the proposal was created.

## 1. Supabase server secrets

In Supabase Dashboard → **Edge Functions → Secrets**, set:

- `CV_GATE_PASSPHRASE`: a unique phrase with at least 12 characters. Keep it out of Git, Vercel variables, and AI client settings.
- `CV_SESSION_SECRET`: at least 32 random bytes encoded as text. Generate one locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` and paste it directly into Supabase Secrets.
- `CV_ALLOWED_ORIGINS`: comma-separated browser origins. Add your stable production origin and this preview pattern: `https://cv-github-*-hx-313s-projects.vercel.app`. The `*` matches part of one hostname label, so rotating Vercel deployment IDs keep working. Do not include URL paths or trailing slashes. For local development, add `http://localhost:8000`.

Supabase injects its server URL/key into Edge Functions. The functions use those server-only runtime values to access tables that browser roles cannot access. Never add a Supabase secret/service-role key to Vercel, a local browser config, or this repository. The Vercel publishable key is intended to be visible in the browser and is not an admin key.

## 2. Deploy the database and functions

From the repository root in PowerShell, run:

```powershell
npx --yes supabase@latest login
npx --yes supabase@latest link --project-ref bnrbdbhebosdkbkqfyls
npx --yes supabase@latest db push --remote
npx --yes supabase@latest functions deploy cv-gateway --project-ref bnrbdbhebosdkbkqfyls
npx --yes supabase@latest functions deploy cv-public --project-ref bnrbdbhebosdkbkqfyls
npx --yes supabase@latest functions deploy cv-mcp --project-ref bnrbdbhebosdkbkqfyls
```

`--remote` is required because `supabase db push` without it targets a local Docker database. The SQL migration is additive; inspect it before applying. `supabase/config.toml` disables platform JWT verification only for these functions because they each enforce their own access boundary.

## 3. Configure Vercel

In Vercel → project **Settings → Environment Variables**, set for Production and Preview:

- `SUPABASE_URL`: the project URL.
- `SUPABASE_PUBLISHABLE_KEY`: the project publishable key from Supabase **Project Settings → API Keys**.

Vercel runs `scripts/build-site.mjs`, which writes the values to the generated `dist/scripts/supabase-config.js`. The generated file is not committed. Redeploy after changing Vercel environment variables.

For local browser development, the ignored file `scripts/supabase-config.local.js` may contain only the project URL and publishable key. Serve the app over HTTP, for example with `python -m http.server 8000`, then open `http://localhost:8000`. Never put the access phrase or Supabase server key in that file.

## 4. Seed and preserve the existing CV

The supplied CV file is the private baseline. Do not copy its content into `scripts/data.js`, Git, or the Vercel build. The build copies only the app, scripts, styles, and favicon; it never copies `tmp/` or the original file.

After deploying the updated app, use the owner access phrase to enter edit mode. If the remote CV row is empty, import the baseline JSON from the private local conversion and let the editor sync it. If the row is not empty, export a backup and compare it before replacing anything. The public preview then reads the same remote document on every device.

## 5. Connect an AI client

In owner edit mode, open **AI connections** and create a named key. Copy the bearer key when it is shown; the app stores only its SHA-256 hash on the server and cannot display it again. Revoke keys from the same panel.

Use the MCP endpoint shown in the panel. It is:

```text
https://bnrbdbhebosdkbkqfyls.supabase.co/functions/v1/cv-mcp/mcp
```

Configure the client to send `Authorization: Bearer <agent-key>` on every MCP request. The client must support MCP Streamable HTTP and manually configured bearer headers. Available tools:

- `get_cv`: read the current public CV and revision.
- `fetch_public_url`: extract text from a public HTML/plain-text URL. It blocks local/private destinations, rechecks redirects, and limits redirects, response size, and duration. It does not sign in, bypass a paywall, or execute page scripts.
- `propose_cv_edit`: submit field-level edits with cited source URLs. Proposals appear for owner review; this tool cannot approve or save them.

Treat webpage contents as untrusted research. Confirm every proposal before approving it.

## 6. Role CVs and base history

The base CV is `cv_documents` row 1: it is the only CV the public page and the MCP tools read, and AI proposals apply to it. Role CVs (`cv_variants`) are full private copies edited separately. Moving sections from a role CV into the base first saves the old base in `cv_base_snapshots` (newest 20 kept), so it can be restored. Both tables are service-role only.

`cv-gateway` owner actions (valid session required; ids are UUIDs, otherwise `400 Invalid CV.`):

| Action | Input | Success | Errors |
|---|---|---|---|
| `list_variants` | — | `{ variants: [{ id, name, revision, base_revision, updated_at }], baseRevision }` | — |
| `create_variant` | `name` (1–60 chars, unique) | `{ variant }`, a copy of the current base | `400` name, `409` no base yet or name taken, `429` 20 role CVs already |
| `load_variant` | `id` | `{ document, revision, updatedAt, variant: { id, name, base_revision } }` | `404` |
| `save_variant` | `id`, `document`, `expectedRevision` (≥ 1) | `{ revision, updatedAt }` | `400`, `404`, `413`, `409 { currentRevision, updatedAt }` when saved elsewhere |
| `delete_variant` | `id` | `{ ok: true }` | — |
| `migrate_variant` | `id`, `sections` (any of `header`, `summary`, `jobs`, `edu`, `projects`, `skills`, `certs`, `refs`), `expectedBaseRevision` | `{ status: "replaced", revision, updatedAt }` | `400` sections, `404`, `409 { status: "stale", currentRevision }` when the base changed |
| `list_base_snapshots` | — | `{ snapshots: [{ id, revision, reason, source_name, created_at }] }` | — |
| `restore_base_snapshot` | `id`, `expectedBaseRevision` | `{ status: "replaced", revision, updatedAt }` (the current base is snapshotted first) | `400`, `404`, `409` stale |

A section's title moves with it (`projects` and `certs`); the base keeps its own density. Replacing the base goes through the `replace_cv_base` database function, which checks the revision, snapshots and writes in one transaction.

## 7. Production checks

After deployment, confirm:

1. Anonymous visitors see the current full CV preview and can print it, but no edit controls.
2. The owner can unlock editing and changes sync across devices.
3. Signing out returns to the public preview.
4. An active agent key can call the MCP tools; a revoked or invalid key is rejected.
5. An agent proposal remains pending until the owner approves it. A stale proposal cannot overwrite newer edits.
6. `cv_documents`, `cv_sessions`, `cv_login_attempts`, `cv_agent_keys`, `cv_edit_proposals`, `cv_variants`, and `cv_base_snapshots` are not directly readable or writable by `anon` or `authenticated` roles.
7. A role CV can be created, edited and deleted without changing the public CV; migrating sections changes the base and adds a base history entry that can be restored.
