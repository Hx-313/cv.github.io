import { McpServer, StreamableHttpTransport } from "npm:mcp-lite@0.8.2";
import { z } from "npm:zod@4.1.12";
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { requestPinnedPage } from "../_shared/pinned-http.ts";
import { publicCvDocument } from "../_shared/public-cv.ts";

const MAX_REQUEST_BYTES = 256 * 1024;
const MAX_CV_BYTES = 512 * 1024;
const MAX_FETCH_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id",
  "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version",
  "Access-Control-Max-Age": "86400",
};

type AgentKey = { id: string; label: string };
type CvDocument = { version: 1; resume: Record<string, unknown>; density: "normal" | "compact" | "relaxed" };
type Change = { path: string; value: unknown; sourceUrl: string };
type ValidatedUrl = { url: URL; addresses: string[] };
type PinnedResponse = { status: number; headers: Headers; body: Uint8Array };
class RequestTooLarge extends Error {}

type AdminClient = ReturnType<typeof createClient<any>>;
let adminClient: AdminClient | null = null;

function db() {
  if (adminClient) return adminClient;
  const url = Deno.env.get("SUPABASE_URL");
  let key = "";
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    key = typeof keys.default === "string" ? keys.default : "";
  } catch {
    key = "";
  }
  key ||= Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !key) throw new Error("server configuration unavailable");
  adminClient = createClient<any>(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  return adminClient;
}

function sha256(value: string) {
  return crypto.subtle.digest("SHA-256", encoder.encode(value)).then((bytes) =>
    Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("")
  );
}

function bearer(request: Request) {
  return /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
}

async function authenticate(request: Request): Promise<AgentKey | null> {
  const token = bearer(request);
  if (!token) return null;
  const client = db();
  const { data, error } = await client.from("cv_agent_keys")
    .select("id, label")
    .eq("token_hash", await sha256(token))
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { error: touchError } = await client.from("cv_agent_keys")
    .update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
  if (touchError) throw touchError;
  return data;
}

function jsonError(status: number, message: string) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function textResult(value: unknown, isError = false) {
  return { isError, content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }] };
}

async function currentCv() {
  const { data, error } = await db().from("cv_documents")
    .select("document, revision, updated_at").eq("id", 1).maybeSingle();
  if (error) throw error;
  return data;
}

function isPublicIpv4(value: string) {
  const parts = value.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || (b === 0 && c === 0) || (b === 0 && c === 2))) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 198 && ((b === 18 || b === 19) || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a === 255 && b === 255 && c === 255) return false;
  return true;
}

function isPublicIpv6(value: string) {
  const address = value.replace(/^\[|\]$/g, "").toLowerCase();
  if (address.includes(".")) {
    const mapped = address.slice(address.lastIndexOf(":") + 1);
    return isPublicIpv4(mapped);
  }
  const halves = address.split("::");
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  const parts = halves.length > 1 ? [...left, ...Array(Math.max(0, missing)).fill("0"), ...right] : left;
  if (parts.length !== 8) return false;
  const values = parts.map((part) => Number.parseInt(part || "0", 16));
  const [first, second] = values;
  if (!Number.isFinite(first) || first < 0x2000 || first > 0x3fff) return false;
  if (first === 0x2001 && (second === 0 || second === 0x0db8 || (second >= 0x0010 && second <= 0x002f))) return false;
  if (first === 0x2002 || (first === 0x3fff && second <= 0x0fff)) return false;
  return true;
}

function isPublicAddress(value: string) {
  return value.includes(":") ? isPublicIpv6(value) : isPublicIpv4(value);
}

async function validatePublicUrl(raw: string): Promise<ValidatedUrl> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Use a valid public HTTP or HTTPS URL."); }
  if (!(["http:", "https:"].includes(url.protocol)) || url.username || url.password) {
    throw new Error("Only credential-free public HTTP or HTTPS URLs are allowed.");
  }
  if (url.port && !((url.protocol === "http:" && url.port === "80") || (url.protocol === "https:" && url.port === "443"))) {
    throw new Error("Only standard HTTP and HTTPS ports are allowed.");
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") ||
      hostname.endsWith(".internal") || hostname === "metadata.google.internal" || hostname === "metadata") {
    throw new Error("Local and metadata hosts are blocked.");
  }

  let addresses: string[];
  if (/^[0-9.]+$/.test(hostname) || hostname.includes(":")) {
    if (!isPublicAddress(hostname)) throw new Error("Private or reserved IP addresses are blocked.");
    addresses = [hostname];
  } else {
    addresses = [];
    try {
      const results = await Promise.allSettled([
        Deno.resolveDns(hostname, "A"),
        Deno.resolveDns(hostname, "AAAA"),
      ]);
      for (const result of results) {
        if (result.status === "fulfilled") addresses.push(...result.value);
        else if (!(result.reason instanceof Error && result.reason.name === "NotFound")) {
          throw new Error("DNS lookup failed");
        }
      }
    } catch {
      throw new Error("The destination could not be checked safely.");
    }
    if (!addresses.length || addresses.some((address) => !isPublicAddress(address))) {
      throw new Error("The destination does not resolve only to public IP addresses.");
    }
  }
  url.hash = "";
  return { url, addresses };
}

function decodeEntities(value: string) {
  const named: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const hex = entity[1]?.toLowerCase() === "x";
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return named[entity.toLowerCase()] ?? match;
  });
}

function htmlToText(html: string) {
  const title = decodeEntities(html.match(/<title[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? "")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
  const text = decodeEntities(html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|canvas|iframe|nav|footer)[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<br\s*\/?\s*>|<\/(p|div|li|h[1-6]|section|article|tr)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ").trim());
  return { title, text: text.slice(0, 40_000) };
}

async function fetchPublicPage(rawUrl: string) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Page retrieval timed out after 10 seconds."));
    }, FETCH_TIMEOUT_MS);
  });
  const operation = (async () => {
    let destination = await validatePublicUrl(rawUrl);
    let response: PinnedResponse | null = null;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      response = await requestPinnedPage(destination, controller.signal, MAX_FETCH_BYTES);
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get("location");
      if (!location || redirects === MAX_REDIRECTS) throw new Error("The page redirected too many times or had an invalid redirect.");
      destination = await validatePublicUrl(new URL(location, destination.url).href);
    }
    if (!response || response.status < 200 || response.status >= 300) throw new Error(`Page request returned HTTP ${response?.status ?? 0}.`);
    const contentType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (contentType !== "text/html" && contentType !== "text/plain") throw new Error("Only HTML and plain text pages can be read.");
    if (response.headers.get("content-encoding") && response.headers.get("content-encoding") !== "identity") {
      throw new Error("Compressed page responses are not supported.");
    }
    const body = decoder.decode(response.body);
    const extracted = contentType === "text/html" ? htmlToText(body) : { title: "", text: body.replace(/\s+/g, " ").trim().slice(0, 40_000) };
    return { finalUrl: destination.url.href, ...extracted };
  })();
  try {
    return await Promise.race([operation, timeout]);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw new Error("Page retrieval timed out after 10 seconds.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

const topFields = new Set(["name", "title", "phone", "email", "location", "summary"]);
const wholeArrays = new Set(["links", "jobs", "edu", "projects", "skills", "certs", "refs"]);
const nestedPaths = [
  /^sectionTitles\.(projects|certs)$/,
  /^links\.\d{1,3}\.(label|url)$/,
  /^jobs\.\d{1,3}\.(title|company|date|desc|paragraph|format)$/,
  /^jobs\.\d{1,3}\.bullets\.\d{1,3}$/,
  /^edu\.\d{1,3}\.(degree|inst|date|gpa)$/,
  /^projects\.\d{1,3}\.(name|desc)$/,
  /^certs\.\d{1,3}\.(name|iss)$/,
  /^refs\.\d{1,3}\.(name|role|email|phone)$/,
];

function validPath(path: string) {
  return topFields.has(path) || wholeArrays.has(path) || nestedPaths.some((pattern) => pattern.test(path));
}

function setChange(resume: Record<string, unknown>, change: Change) {
  if (topFields.has(change.path) || wholeArrays.has(change.path)) {
    resume[change.path] = change.value;
    return;
  }
  const parts = change.path.split(".");
  let cursor: unknown = resume;
  for (let index = 0; index < parts.length - 1; index++) {
    const part = parts[index];
    if (Array.isArray(cursor)) {
      const position = Number(part);
      if (!Number.isSafeInteger(position) || position < 0 || position >= cursor.length) throw new Error(`Path does not exist: ${change.path}`);
      cursor = cursor[position];
    } else if (cursor && typeof cursor === "object") {
      cursor = (cursor as Record<string, unknown>)[part];
    } else throw new Error(`Path does not exist: ${change.path}`);
    if (!cursor || typeof cursor !== "object") throw new Error(`Path does not exist: ${change.path}`);
  }
  const last = parts.at(-1)!;
  if (Array.isArray(cursor)) {
    const position = Number(last);
    if (!Number.isSafeInteger(position) || position < 0 || position >= cursor.length) throw new Error(`Path does not exist: ${change.path}`);
    cursor[position] = change.value;
  } else if (cursor && typeof cursor === "object") {
    (cursor as Record<string, unknown>)[last] = change.value;
  } else throw new Error(`Path does not exist: ${change.path}`);
}

function isCvDocument(value: unknown): value is CvDocument {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const doc = value as Record<string, unknown>;
  if (doc.version !== 1 || !doc.resume || typeof doc.resume !== "object" || Array.isArray(doc.resume) ||
      !["normal", "compact", "relaxed"].includes(String(doc.density))) return false;
  const resume = doc.resume as Record<string, unknown>;
  const str = (value: unknown, max = 12_000) => typeof value === "string" && value.length <= max;
  const rows = (key: string, fields: string[]) => Array.isArray(resume[key]) && resume[key].length <= 250 &&
    resume[key].every((row) => !!row && typeof row === "object" && !Array.isArray(row) &&
      fields.every((field) => (row as Record<string, unknown>)[field] === undefined || str((row as Record<string, unknown>)[field])));
  const titles = resume.sectionTitles;
  return ["name", "title", "phone", "email", "location", "summary"].every((key) => str(resume[key])) &&
    Array.isArray(resume.links) && resume.links.length <= 250 && resume.links.every((row) =>
      !!row && typeof row === "object" && str((row as Record<string, unknown>).label, 200) && str((row as Record<string, unknown>).url, 2048)) &&
    Array.isArray(resume.jobs) && resume.jobs.length <= 250 && resume.jobs.every((row) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) return false;
      const job = row as Record<string, unknown>;
      return ["title", "company", "date", "desc", "paragraph", "format"].every((key) => job[key] === undefined || str(job[key])) &&
        (job.bullets === undefined || (Array.isArray(job.bullets) && job.bullets.length <= 1000 && job.bullets.every((item) => str(item))));
    }) && rows("edu", ["degree", "inst", "date", "gpa"]) && rows("projects", ["name", "desc"]) &&
    Array.isArray(resume.skills) && resume.skills.length <= 1000 && resume.skills.every((item) => str(item, 500)) &&
    rows("certs", ["name", "iss"]) && rows("refs", ["name", "role", "email", "phone"]) &&
    !!titles && typeof titles === "object" && str((titles as Record<string, unknown>).projects, 60) &&
    str((titles as Record<string, unknown>).certs, 60);
}

async function boundedRequest(request: Request) {
  if (request.method !== "POST") return request;
  const reader = request.body?.getReader();
  if (!reader) return request;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_REQUEST_BYTES) {
        await reader.cancel();
        throw new RequestTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return new Request(request.url, { method: request.method, headers: request.headers, body, signal: request.signal });
}

const mcpSchemaAdapter = (schema: unknown) => z.toJSONSchema(schema as z.ZodType);

function buildServer(agent: AgentKey) {
  const server = new McpServer({ name: "personal-cv-editor", version: "1.0.0", schemaAdapter: mcpSchemaAdapter });

  server.tool("get_cv", {
    description: "Read the current public CV and its revision. This tool cannot make changes.",
    inputSchema: z.object({}),
    handler: async () => {
      const current = await currentCv();
      return textResult(current ? { document: publicCvDocument(current.document), revision: current.revision, updatedAt: current.updated_at } : { document: null, revision: 0 });
    },
  });

  server.tool("fetch_public_url", {
    description: "Read text from a public HTTP or HTTPS web page for research. Private hosts, authentication, paywalls, and large pages are blocked.",
    inputSchema: z.object({ url: z.string().url().max(2048) }),
    handler: async ({ url }: { url: string }) => {
      try { return textResult(await fetchPublicPage(url)); }
      catch (error) { return textResult(error instanceof Error ? error.message : "Could not read that public page.", true); }
    },
  });

  server.tool("propose_cv_edit", {
    description: "Submit suggested CV changes for the owner to review. This creates a pending proposal and never changes the CV directly.",
    inputSchema: z.object({
      baseRevision: z.number().int().nonnegative(),
      rationale: z.string().trim().min(1).max(2000),
      sources: z.array(z.string().url().max(2048)).min(1).max(20),
      changes: z.array(z.object({ path: z.string().min(1).max(120), value: z.any(), sourceUrl: z.string().url().max(2048) })).min(1).max(100),
    }),
    handler: async ({ baseRevision, rationale, sources, changes }: { baseRevision: number; rationale: string; sources: string[]; changes: Change[] }) => {
      try {
        const validatedSources = await Promise.all(sources.map((source) => validatePublicUrl(source)));
        const uniqueSources = [...new Set(validatedSources.map((source) => source.url.href))];
        const normalizedChanges = changes.map((change) => {
          const source = new URL(change.sourceUrl);
          source.hash = "";
          return { ...change, sourceUrl: source.href };
        });
        for (const source of [...uniqueSources, ...normalizedChanges.map((change) => change.sourceUrl)]) {
          const parsed = new URL(source);
          if (!(["http:", "https:"].includes(parsed.protocol)) || parsed.username || parsed.password) {
            throw new Error("Sources must be credential-free HTTP or HTTPS URLs.");
          }
        }
        if (normalizedChanges.some((change) => !validPath(change.path) || !uniqueSources.includes(change.sourceUrl))) {
          throw new Error("Each change must use a supported CV field path and cite a URL listed in sources.");
        }
        if (normalizedChanges.some((change) => encoder.encode(JSON.stringify(change.value)).length > 30_000)) {
          throw new Error("A change value exceeds the 30 KiB limit.");
        }
        const current = await currentCv();
        const revision = current?.revision ?? 0;
        if (revision !== baseRevision) throw new Error(`The CV is now at revision ${revision}. Refresh it with get_cv before proposing changes.`);
        const { count, error: countError } = await db().from("cv_edit_proposals")
          .select("id", { count: "exact", head: true })
          .eq("agent_key_id", agent.id).eq("status", "pending");
        if (countError) throw countError;
        if ((count ?? 0) >= 20) throw new Error("This agent has 20 pending proposals. The owner must review them before more can be submitted.");
        const sourceDocument = current?.document as CvDocument | null;
        if (sourceDocument && !isCvDocument(sourceDocument)) throw new Error("The current CV document has an unsupported format.");
        const proposed = structuredClone(sourceDocument ?? { version: 1, resume: {}, density: "normal" as const });
        for (const change of normalizedChanges) setChange(proposed.resume, change);
        if (!isCvDocument(proposed) || encoder.encode(JSON.stringify(proposed)).length > MAX_CV_BYTES) {
          throw new Error("The proposed CV is invalid or exceeds the 512 KiB document limit.");
        }
        const { data, error } = await db().from("cv_edit_proposals").insert({
          agent_key_id: agent.id,
          agent_label: agent.label,
          base_revision: baseRevision,
          rationale: rationale.trim(),
          sources: uniqueSources,
          changes: normalizedChanges,
          proposed_document: proposed,
        }).select("id, status, created_at").single();
        if (error) throw error;
        return textResult({ proposalId: data.id, status: data.status, createdAt: data.created_at, ownerApprovalRequired: true });
      } catch (error) {
        return textResult(error instanceof Error ? error.message : "The proposal could not be submitted.", true);
      }
    },
  });
  return server;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (!["GET", "POST", "DELETE"].includes(request.method)) return jsonError(405, "Method not allowed");
  if (request.method === "POST" && Number(request.headers.get("content-length") ?? 0) > MAX_REQUEST_BYTES) {
    return jsonError(413, "MCP request is too large");
  }
  try {
    const agent = await authenticate(request);
    if (!agent) return new Response(JSON.stringify({ error: "A valid agent bearer key is required." }), {
      status: 401,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "WWW-Authenticate": "Bearer" },
    });
    const handler = new StreamableHttpTransport().bind(buildServer(agent));
    const bounded = await boundedRequest(request);
    const response = await handler(bounded);
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  } catch (error) {
    if (error instanceof RequestTooLarge) return jsonError(413, "MCP request is too large");
    console.error("MCP request failed", error instanceof Error ? error.name : "UnknownError");
    return jsonError(500, "MCP request failed");
  }
});
