import { createClient } from "npm:@supabase/supabase-js@2";

type CvDocument = {
  version: 1;
  resume: Record<string, unknown>;
  density: "normal" | "compact" | "relaxed";
};

type GatewayRequest =
  | { action: "login"; passphrase: string }
  | { action: "load" }
  | { action: "save"; document: CvDocument; expectedRevision: number }
  | { action: "logout" };

const encoder = new TextEncoder();
const MAX_DOCUMENT_BYTES = 512 * 1024;
const MAX_REQUEST_BYTES = MAX_DOCUMENT_BYTES + 4096;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

let adminClient: ReturnType<typeof createClient> | null = null;

function configuredOrigins(): Set<string> {
  return new Set(
    (Deno.env.get("CV_ALLOWED_ORIGINS") ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => {
        try {
          return new URL(value).origin.toLowerCase();
        } catch {
          return "";
        }
      })
      .filter(Boolean),
  );
}

function corsHeaders(origin: string): HeadersInit {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function jsonResponse(
  origin: string,
  body: Record<string, unknown>,
  status = 200,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function errorResponse(origin: string, status: number, error: string): Response {
  return jsonResponse(origin, { error }, status);
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return hex(new Uint8Array(digest));
}

async function hmacSha256(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return hex(new Uint8Array(signature));
}

async function sameSecret(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(left), sha256(right)]);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function getAdminClient() {
  if (adminClient) return adminClient;

  const url = Deno.env.get("SUPABASE_URL");
  let secretKey = "";
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    secretKey = typeof keys.default === "string" ? keys.default : "";
  } catch {
    secretKey = "";
  }
  secretKey ||= Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !secretKey) throw new Error("missing Supabase server configuration");

  adminClient = createClient(url, secretKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return adminClient;
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  const real = request.headers.get("x-real-ip");
  // The platform appends the connecting address after any client-supplied values.
  return (forwarded?.split(",").at(-1) ?? real ?? "unknown").trim().slice(0, 128) || "unknown";
}

function isCvDocument(value: unknown): value is CvDocument {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const document = value as Partial<CvDocument>;
  return document.version === 1 &&
    !!document.resume && typeof document.resume === "object" && !Array.isArray(document.resume) &&
    ["normal", "compact", "relaxed"].includes(String(document.density));
}

class RequestTooLarge extends Error {}

async function readJsonBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("empty request");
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
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function tokenFrom(request: Request): string | null {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("authorization") ?? "");
  return match?.[1] ?? null;
}

async function requireSession(request: Request, db: ReturnType<typeof createClient>) {
  const token = tokenFrom(request);
  if (!token) return null;

  const tokenHash = await sha256(token);
  const { data, error } = await db
    .from("cv_sessions")
    .select("id, expires_at, revoked_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (error) throw error;
  if (!data || data.revoked_at || Date.parse(data.expires_at) <= Date.now()) return null;
  return data;
}

async function handleLogin(
  request: Request,
  origin: string,
  body: GatewayRequest,
  db: ReturnType<typeof createClient>,
): Promise<Response> {
  if (!("passphrase" in body) || typeof body.passphrase !== "string" || body.passphrase.length > 1024) {
    return errorResponse(origin, 400, "Invalid request");
  }

  const gatePhrase = Deno.env.get("CV_GATE_PASSPHRASE") ?? "";
  const sessionSecret = Deno.env.get("CV_SESSION_SECRET") ?? "";
  if (encoder.encode(gatePhrase).length < 12 || encoder.encode(sessionSecret).length < 32) {
    return errorResponse(origin, 503, "Remote access is not configured");
  }

  const ipHash = await hmacSha256(clientIp(request), sessionSecret);
  const { data: attempt, error: attemptError } = await db
    .from("cv_login_attempts")
    .select("locked_until")
    .eq("ip_hash", ipHash)
    .maybeSingle();
  if (attemptError) throw attemptError;
  if (attempt?.locked_until && Date.parse(attempt.locked_until) > Date.now()) {
    return errorResponse(origin, 429, "Too many attempts. Try again later.");
  }

  if (!(await sameSecret(body.passphrase, gatePhrase))) {
    const { data: lockedUntil, error: rateError } = await db.rpc("record_cv_login_failure", {
      p_ip_hash: ipHash,
    });
    if (rateError) throw rateError;
    const locked = typeof lockedUntil === "string" && Date.parse(lockedUntil) > Date.now();
    return errorResponse(origin, locked ? 429 : 401, locked ? "Too many attempts. Try again later." : "Access denied");
  }

  const { error: clearError } = await db.from("cv_login_attempts").delete().eq("ip_hash", ipHash);
  if (clearError) throw clearError;

  const token = encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  const { error: insertError } = await db.from("cv_sessions").insert({
    token_hash: await sha256(token),
    expires_at: expiresAt,
  });
  if (insertError) throw insertError;
  return jsonResponse(origin, { token, expiresAt });
}

async function currentDocument(db: ReturnType<typeof createClient>) {
  const { data, error } = await db
    .from("cv_documents")
    .select("document, revision, updated_at")
    .eq("id", 1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function handleSave(
  origin: string,
  body: GatewayRequest,
  db: ReturnType<typeof createClient>,
): Promise<Response> {
  if (body.action !== "save" || !isCvDocument(body.document) ||
      !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0) {
    return errorResponse(origin, 400, "Invalid document");
  }

  if (encoder.encode(JSON.stringify(body.document)).length > MAX_DOCUMENT_BYTES) {
    return errorResponse(origin, 413, "CV is too large");
  }

  const updatedAt = new Date().toISOString();
  if (body.expectedRevision === 0) {
    const { data, error } = await db.from("cv_documents").insert({
      id: 1,
      document: body.document,
      revision: 1,
      updated_at: updatedAt,
    }).select("revision, updated_at").maybeSingle();
    if (!error && data) return jsonResponse(origin, { revision: data.revision, updatedAt: data.updated_at });
    if (error?.code !== "23505") throw error ?? new Error("document insert returned no row");
  } else {
    const { data, error } = await db.from("cv_documents").update({
      document: body.document,
      revision: body.expectedRevision + 1,
      updated_at: updatedAt,
    }).eq("id", 1).eq("revision", body.expectedRevision)
      .select("revision, updated_at").maybeSingle();
    if (error) throw error;
    if (data) return jsonResponse(origin, { revision: data.revision, updatedAt: data.updated_at });
  }

  const current = await currentDocument(db);
  return jsonResponse(origin, {
    error: "CV changed on another device",
    currentRevision: current?.revision ?? 0,
    updatedAt: current?.updated_at ?? null,
  }, 409);
}

async function handleRequest(request: Request): Promise<Response> {
  const originHeader = request.headers.get("origin");
  const allowedOrigins = configuredOrigins();
  const origin = originHeader ? new URL(originHeader).origin.toLowerCase() : "";
  if (!origin || !allowedOrigins.has(origin)) return new Response("Forbidden", { status: 403 });

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (request.method !== "POST") return errorResponse(origin, 405, "Method not allowed");
  if ((Number(request.headers.get("content-length")) || 0) > MAX_REQUEST_BYTES) {
    return errorResponse(origin, 413, "Request is too large");
  }
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return errorResponse(origin, 415, "Content type must be JSON");
  }

  let body: GatewayRequest;
  try {
    body = await readJsonBody(request) as GatewayRequest;
  } catch (error) {
    if (error instanceof RequestTooLarge) return errorResponse(origin, 413, "Request is too large");
    return errorResponse(origin, 400, "Invalid request");
  }
  if (!body || typeof body !== "object" || typeof body.action !== "string") {
    return errorResponse(origin, 400, "Invalid request");
  }

  const db = getAdminClient();
  if (body.action === "login") return handleLogin(request, origin, body, db);
  if (!["load", "save", "logout"].includes(body.action)) return errorResponse(origin, 400, "Unknown action");

  const session = await requireSession(request, db);
  if (!session) return errorResponse(origin, 401, "Access denied");

  if (body.action === "load") {
    const document = await currentDocument(db);
    return jsonResponse(origin, document ? {
      document: document.document,
      revision: document.revision,
      updatedAt: document.updated_at,
    } : { document: null });
  }

  if (body.action === "save") return handleSave(origin, body, db);

  const { error } = await db.from("cv_sessions")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", session.id)
    .is("revoked_at", null);
  if (error) throw error;
  return jsonResponse(origin, { ok: true });
}

Deno.serve(async (request) => {
  try {
    return await handleRequest(request);
  } catch (error) {
    console.error("CV gateway request failed", error instanceof Error ? error.name : "UnknownError");
    const originHeader = request.headers.get("origin") ?? "";
    let origin = "";
    try { origin = new URL(originHeader).origin.toLowerCase(); } catch {}
    if (!configuredOrigins().has(origin)) return new Response("Request failed", { status: 500 });
    return errorResponse(origin, 500, "Remote request failed");
  }
});
