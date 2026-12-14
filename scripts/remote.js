/* Private CV persistence through the cv-gateway Edge Function. */
(function (window) {
  const SESSION_KEY = "cv_remote_session";
  const REVISION_KEY = "cv_remote_revision";
  const ACTIVE_VARIANT_KEY = "cv_active_variant";
  let revision = Number(localStorage.getItem(REVISION_KEY)) || 0;
  let timer = null;
  let expiryTimer = null;
  let pending = null;
  let sending = false;
  let conflicted = false;
  const listeners = new Set();

  function config() {
    return window.CV_SUPABASE_CONFIG || {};
  }

  function isConfigured() {
    const { url, publishableKey } = config();
    return typeof url === "string" && /^https:\/\//i.test(url) &&
      typeof publishableKey === "string" && publishableKey.length > 0;
  }

  function storedSession() {
    try {
      const value = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
      return value && typeof value.token === "string" ? value : null;
    } catch {
      return null;
    }
  }

  function session() {
    const value = storedSession();
    return value && Date.parse(value.expiresAt) > Date.now() ? value : null;
  }

  function hasSession() {
    return !!session();
  }

  function clearSession() {
    localStorage.removeItem(SESSION_KEY);
    if (expiryTimer) clearTimeout(expiryTimer);
    expiryTimer = null;
  }

  function scheduleExpiry() {
    if (expiryTimer) clearTimeout(expiryTimer);
    expiryTimer = null;
    const value = storedSession();
    if (!value) return;
    const remaining = Date.parse(value.expiresAt) - Date.now();
    if (remaining <= 0) {
      clearSession();
      status("locked");
      return;
    }
    expiryTimer = setTimeout(() => {
      if (session()) scheduleExpiry();
      else {
        clearSession();
        status("locked");
      }
    }, Math.min(remaining, 2147480000));
  }

  function onStatus(callback) {
    listeners.add(callback);
    return () => listeners.delete(callback);
  }

  function status(name, detail) {
    listeners.forEach((callback) => callback(name, detail));
  }

  async function request(action, payload = {}, sessionOverride = null) {
    if (!isConfigured()) throw new RemoteError("Supabase is not configured", 0);
    const { url, publishableKey } = config();
    const current = sessionOverride || session();
    const headers = { "Content-Type": "application/json", apikey: publishableKey };
    if (action !== "login" && current) headers.Authorization = "Bearer " + current.token;

    let response;
    try {
      response = await fetch(url.replace(/\/$/, "") + "/functions/v1/cv-gateway", {
        method: "POST",
        headers,
        body: JSON.stringify({ action, ...payload })
      });
    } catch {
      const message = window.location.protocol === "file:"
        ? "Open this app from its website or a local web server. The CV gateway blocks file:// pages."
        : "Could not reach Supabase. Check the network and allowed site origins.";
      throw new RemoteError(message, 0);
    }

    let result = {};
    try { result = await response.json(); } catch {}
    if (!response.ok) {
      if (response.status === 401 && action !== "login") clearSession();
      const fallback = response.status === 404
        ? "The CV gateway is not deployed or the project URL is incorrect. See supabase/README.md."
        : response.status === 403
          ? "This site origin is not allowed by the CV gateway. Add it to CV_ALLOWED_ORIGINS."
          : `Remote request failed (${response.status})`;
      const message = typeof result.error === "string" ? result.error
        : typeof result.message === "string" ? result.message
          : fallback;
      throw new RemoteError(message, response.status, result);
    }
    return result;
  }

  function rememberRevision(value) {
    revision = Number.isSafeInteger(value) && value >= 0 ? value : 0;
    localStorage.setItem(REVISION_KEY, String(revision));
  }

  async function login(passphrase) {
    const result = await request("login", { passphrase });
    localStorage.setItem(SESSION_KEY, JSON.stringify({ token: result.token, expiresAt: result.expiresAt }));
    scheduleExpiry();
    return result;
  }

  /* The open role CV ({ id, name }), or null for the base CV. The local draft and revision belong to it. */
  function activeVariant() {
    try {
      const value = JSON.parse(localStorage.getItem(ACTIVE_VARIANT_KEY) || "null");
      return value && typeof value.id === "string" && typeof value.name === "string" ? value : null;
    } catch {
      return null;
    }
  }

  function setActiveVariant(variant) {
    if (variant) localStorage.setItem(ACTIVE_VARIANT_KEY, JSON.stringify({ id: variant.id, name: variant.name }));
    else localStorage.removeItem(ACTIVE_VARIANT_KEY);
  }

  async function load() {
    const variant = activeVariant();
    let result;
    try {
      result = variant ? await request("load_variant", { id: variant.id }) : await request("load");
    } catch (error) {
      if (variant && error.status === 404) {
        // The local draft belonged to the deleted role CV; it must not be pushed into the base.
        setActiveVariant(null);
        localStorage.removeItem("cv_local_updated_at");
      }
      throw error;
    }
    conflicted = false;
    pending = null;
    if (timer) clearTimeout(timer);
    rememberRevision(result.revision || 0);
    return result;
  }

  async function save(document, expectedRevision = revision) {
    const variant = activeVariant();
    const result = variant
      ? await request("save_variant", { id: variant.id, document, expectedRevision })
      : await request("save", { document, expectedRevision });
    rememberRevision(result.revision);
    localStorage.setItem("cv_last_synced_at", result.updatedAt);
    localStorage.setItem("cv_local_updated_at", result.updatedAt);
    status("synced", result);
    return result;
  }

  async function logout() {
    const current = session();
    clearSession();
    pending = null;
    if (timer) clearTimeout(timer);
    status("local");
    if (current) await request("logout", {}, current);
  }

  async function createAgentKey(label) {
    return request("create_agent_key", { label });
  }

  async function listAgentKeys() {
    return request("list_agent_keys");
  }

  async function revokeAgentKey(id) {
    return request("revoke_agent_key", { id });
  }

  async function listProposals() {
    return request("list_proposals");
  }

  async function reviewProposal(id, decision) {
    if (decision === "approve" && (pending || sending || conflicted)) {
      throw new RemoteError("Save or resolve your local edits before approving an AI proposal.", 400);
    }
    const result = await request("review_proposal", { id, decision });
    if (decision === "approve" && !activeVariant() && Number.isSafeInteger(result.revision)) rememberRevision(result.revision);
    return result;
  }

  /* Opens a role CV, or the base CV when variant is null. Refused while edits are unsaved, so none are lost. */
  async function openVariant(variant) {
    if (pending || sending || conflicted) {
      throw new RemoteError("Wait until your edits are saved before switching CVs.", 409);
    }
    setActiveVariant(variant);
    return load();
  }

  async function listVariants() {
    return request("list_variants");
  }

  async function createVariant(name) {
    return request("create_variant", { name });
  }

  async function deleteVariant(id) {
    const result = await request("delete_variant", { id });
    if (activeVariant()?.id === id) setActiveVariant(null);
    return result;
  }

  async function migrateVariant(id, sections, expectedBaseRevision) {
    return request("migrate_variant", { id, sections, expectedBaseRevision });
  }

  async function listBaseSnapshots() {
    return request("list_base_snapshots");
  }

  async function restoreBaseSnapshot(id, expectedBaseRevision) {
    return request("restore_base_snapshot", { id, expectedBaseRevision });
  }

  function hasUnsavedChanges() {
    return !!(pending || sending || conflicted);
  }

  async function flush() {
    if (sending || !pending || !hasSession()) return;
    sending = true;
    const document = pending;
    pending = null;
    status("saving");
    try {
      await save(document, revision);
    } catch (error) {
      pending = document;
      if (error.status === 409) status("conflict", error.details);
      else if (error.status === 401) status("locked", error);
      else status("offline", error);
      if (error.status === 409) conflicted = true;
      return;
    } finally {
      sending = false;
    }
    if (pending) flush();
  }

  function queueSave(document) {
    if (!hasSession()) {
      status(storedSession() ? "locked" : "local");
      return;
    }
    pending = JSON.parse(JSON.stringify(document));
    if (conflicted) {
      status("conflict");
      return;
    }
    if (timer) clearTimeout(timer);
    status("saving");
    timer = setTimeout(flush, 900);
  }

  function markConflict(details) {
    conflicted = true;
    status("conflict", details);
  }

  window.addEventListener("online", () => { if (pending) flush(); });
  scheduleExpiry();

  class RemoteError extends Error {
    constructor(message, statusCode, details) {
      super(message);
      this.name = "RemoteError";
      this.status = statusCode;
      this.details = details;
    }
  }

  window.CVRemote = {
    isConfigured,
    login,
    load,
    save,
    logout,
    createAgentKey,
    listAgentKeys,
    revokeAgentKey,
    listProposals,
    reviewProposal,
    activeVariant,
    openVariant,
    listVariants,
    createVariant,
    deleteVariant,
    migrateVariant,
    listBaseSnapshots,
    restoreBaseSnapshot,
    hasUnsavedChanges,
    queueSave,
    markConflict,
    onStatus,
    hasSession,
    clearSession
  };
})(window);

/* Anonymous read-only projection used for the public CV preview. */
(function (window) {
  async function load() {
    const { url, publishableKey } = window.CV_SUPABASE_CONFIG || {};
    if (typeof url !== "string" || !/^https:\/\//i.test(url) || typeof publishableKey !== "string" || !publishableKey) {
      throw new Error("Public CV access is not configured for this deployment.");
    }
    let response;
    try {
      response = await fetch(url.replace(/\/$/, "") + "/functions/v1/cv-public", {
        headers: { apikey: publishableKey },
        cache: "no-store",
      });
    } catch {
      throw new Error("Could not load the public CV. Check the network and Supabase function deployment.");
    }
    let result = {};
    try { result = await response.json(); } catch {}
    if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : `Public CV request failed (${response.status}).`);
    return result;
  }
  window.CVPublic = { load };
})(window);
