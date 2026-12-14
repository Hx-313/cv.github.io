import {
  isRecordId,
  MAX_VARIANTS,
  mergeSections,
  migrationSections,
  variantName,
} from "./variants.mjs";

export const VARIANT_ACTIONS = [
  "list_variants",
  "create_variant",
  "load_variant",
  "save_variant",
  "delete_variant",
  "migrate_variant",
  "list_base_snapshots",
  "restore_base_snapshot",
];

type Helpers = {
  // deno-lint-ignore no-explicit-any
  db: any;
  origin: string;
  json: (origin: string, body: Record<string, unknown>, status?: number) => Response;
  fail: (origin: string, status: number, error: string) => Response;
  isCvDocument: (value: unknown) => boolean;
  documentTooLarge: (value: unknown) => boolean;
  // deno-lint-ignore no-explicit-any
  base: () => Promise<any>;
};

const VARIANT_COLUMNS = "id, name, revision, base_revision, updated_at";
const UNIQUE_VIOLATION = "23505";

function validRevision(value: unknown, minimum: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= minimum;
}

/* Replaces the base through replace_cv_base (snapshot + revision check in one transaction). */
async function replaceBase(
  h: Helpers,
  document: unknown,
  expectedRevision: number,
  reason: "migrate" | "restore",
  sourceName: string | null,
): Promise<Response> {
  const { data, error } = await h.db.rpc("replace_cv_base", {
    p_document: document,
    p_expected_revision: expectedRevision,
    p_reason: reason,
    p_source_name: sourceName,
  });
  if (error) throw error;
  if (data?.status === "stale") {
    return h.json(h.origin, { error: "The base CV changed. Reload it and try again.", ...data }, 409);
  }
  const current = await h.base();
  return h.json(h.origin, {
    status: "replaced",
    revision: current?.revision ?? data?.revision,
    updatedAt: current?.updated_at ?? null,
  });
}

// deno-lint-ignore no-explicit-any
export async function handleVariantAction(body: any, h: Helpers): Promise<Response | null> {
  const { db, origin, json, fail } = h;

  if (body.action === "list_variants") {
    const [{ data, error }, current] = await Promise.all([
      db.from("cv_variants").select(VARIANT_COLUMNS).order("name"),
      h.base(),
    ]);
    if (error) throw error;
    return json(origin, { variants: data ?? [], baseRevision: current?.revision ?? 0 });
  }

  if (body.action === "create_variant") {
    const name = variantName(body.name);
    if (!name) return fail(origin, 400, "Use a role CV name from 1 to 60 characters.");
    const { count, error: countError } = await db.from("cv_variants").select("id", { count: "exact", head: true });
    if (countError) throw countError;
    if ((count ?? 0) >= MAX_VARIANTS) return fail(origin, 429, "Delete a role CV before creating another.");
    const current = await h.base();
    if (!current) return fail(origin, 409, "Save the base CV before creating a role CV.");
    const { data, error } = await db.from("cv_variants").insert({
      name,
      document: current.document,
      base_revision: current.revision,
    }).select(VARIANT_COLUMNS).single();
    if (error?.code === UNIQUE_VIOLATION) return fail(origin, 409, "A role CV with this name already exists.");
    if (error) throw error;
    return json(origin, { variant: data });
  }

  if (!isRecordId(body.id)) return fail(origin, 400, "Invalid CV.");

  if (body.action === "load_variant") {
    const { data, error } = await db.from("cv_variants")
      .select(`${VARIANT_COLUMNS}, document`).eq("id", body.id).maybeSingle();
    if (error) throw error;
    if (!data) return fail(origin, 404, "This role CV no longer exists.");
    return json(origin, {
      document: data.document,
      revision: data.revision,
      updatedAt: data.updated_at,
      variant: { id: data.id, name: data.name, base_revision: data.base_revision },
    });
  }

  if (body.action === "save_variant") {
    if (!h.isCvDocument(body.document) || !validRevision(body.expectedRevision, 1)) {
      return fail(origin, 400, "Invalid document");
    }
    if (h.documentTooLarge(body.document)) return fail(origin, 413, "CV is too large");
    const updatedAt = new Date().toISOString();
    const { data, error } = await db.from("cv_variants").update({
      document: body.document,
      revision: body.expectedRevision + 1,
      updated_at: updatedAt,
    }).eq("id", body.id).eq("revision", body.expectedRevision).select("revision, updated_at").maybeSingle();
    if (error) throw error;
    if (data) return json(origin, { revision: data.revision, updatedAt: data.updated_at });
    const { data: current, error: currentError } = await db.from("cv_variants")
      .select("revision, updated_at").eq("id", body.id).maybeSingle();
    if (currentError) throw currentError;
    if (!current) return fail(origin, 404, "This role CV no longer exists.");
    return json(origin, {
      error: "CV changed on another device",
      currentRevision: current.revision,
      updatedAt: current.updated_at,
    }, 409);
  }

  if (body.action === "delete_variant") {
    const { error } = await db.from("cv_variants").delete().eq("id", body.id);
    if (error) throw error;
    return json(origin, { ok: true });
  }

  if (body.action === "migrate_variant") {
    const sections = migrationSections(body.sections);
    if (!sections || !validRevision(body.expectedBaseRevision, 1)) return fail(origin, 400, "Choose at least one section.");
    const [{ data: variant, error }, current] = await Promise.all([
      db.from("cv_variants").select("name, document").eq("id", body.id).maybeSingle(),
      h.base(),
    ]);
    if (error) throw error;
    if (!variant) return fail(origin, 404, "This role CV no longer exists.");
    if (!current) return fail(origin, 409, "Save the base CV first.");
    const merged = mergeSections(current.document, variant.document, sections);
    const response = await replaceBase(h, merged, body.expectedBaseRevision, "migrate", variant.name);
    if (response.ok) {
      const result = await response.clone().json();
      const { error: syncError } = await db.from("cv_variants")
        .update({ base_revision: result.revision }).eq("id", body.id);
      if (syncError) throw syncError;
    }
    return response;
  }

  if (body.action === "list_base_snapshots") {
    const { data, error } = await db.from("cv_base_snapshots")
      .select("id, revision, reason, source_name, created_at").order("created_at", { ascending: false }).limit(20);
    if (error) throw error;
    return json(origin, { snapshots: data ?? [] });
  }

  if (body.action === "restore_base_snapshot") {
    if (!validRevision(body.expectedBaseRevision, 1)) return fail(origin, 400, "Invalid request");
    const { data, error } = await db.from("cv_base_snapshots").select("document").eq("id", body.id).maybeSingle();
    if (error) throw error;
    if (!data) return fail(origin, 404, "This snapshot no longer exists.");
    return replaceBase(h, data.document, body.expectedBaseRevision, "restore", null);
  }

  return null;
}
