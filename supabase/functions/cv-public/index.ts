import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { publicCvDocument } from "../_shared/public-cv.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "apikey, content-type",
  "Cache-Control": "no-store",
  "Vary": "Origin",
};

type AdminClient = ReturnType<typeof createClient<any>>;
let adminClient: AdminClient | null = null;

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
  adminClient = createClient<any>(url, secretKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return adminClient;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  if (request.method !== "GET") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8", Allow: "GET, OPTIONS" },
    });
  }

  try {
    const { data, error } = await getAdminClient()
      .from("cv_documents")
      .select("document, revision, updated_at")
      .eq("id", 1)
      .maybeSingle();
    if (error) throw error;
    return new Response(JSON.stringify(data ? {
      document: publicCvDocument(data.document),
      revision: data.revision,
      updatedAt: data.updated_at,
    } : { document: null }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
    });
  } catch (error) {
    console.error("Public CV read failed", error instanceof Error ? error.name : "UnknownError");
    return new Response(JSON.stringify({ error: "Public CV is temporarily unavailable" }), {
      status: 503,
      headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
    });
  }
});
