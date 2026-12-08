/* Application state, private sign-in, guided editing, and page controls. */
const CV_STEPS = [
  ["basics", "Basics", "Contact details and summary"],
  ["experience", "Experience", "Roles, dates, and achievements"],
  ["education", "Education", "Degrees and results"],
  ["projects", "Projects", "Selected work and project details"],
  ["skills", "Skills", "Your skill list"],
  ["certifications", "Certifications", "Certificates and issuers"],
  ["references", "References", "Professional references"]
];
let activeStep = "basics";
let activeView = "form";
let currentPreviewPage = 1;
let remoteBaselineRequired = false;
let publicLoadId = 0;

function normalizeResume(value) {
  const base = createDefaultResume();
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const rows = (key) => Array.isArray(source[key]) ? source[key].filter((item) => item && typeof item === "object" && !Array.isArray(item)) : [];
  const titles = source.sectionTitles && typeof source.sectionTitles === "object" ? source.sectionTitles : {};
  return {
    ...base,
    ...source,
    links: rows("links").map((item) => ({ label: String(item.label || ""), url: String(item.url || "") })),
    jobs: rows("jobs").map((item) => ({ ...item, bullets: Array.isArray(item.bullets) ? item.bullets.map(String) : [] })),
    edu: rows("edu"),
    projects: rows("projects"),
    skills: Array.isArray(source.skills) ? source.skills.map(String) : [],
    certs: rows("certs"),
    refs: rows("refs"),
    sectionTitles: {
      projects: typeof titles.projects === "string" ? titles.projects : base.sectionTitles.projects,
      certs: typeof titles.certs === "string" ? titles.certs : base.sectionTitles.certs
    }
  };
}

function replaceResume(value) {
  const next = normalizeResume(value);
  Object.keys(D).forEach((key) => delete D[key]);
  Object.assign(D, next);
}

function readLocalResume() {
  try {
    const saved = JSON.parse(localStorage.getItem("cv_data") || "null");
    return saved && typeof saved === "object" ? normalizeResume(saved) : createDefaultResume();
  } catch {
    return createDefaultResume();
  }
}

function hasResumeContent(resume) {
  if ([resume.name, resume.title, resume.phone, resume.email, resume.location, resume.summary].some((value) => String(value || "").trim())) return true;
  const hasValue = (value) => {
    if (typeof value === "string") return !!value.trim();
    if (Array.isArray(value)) return value.some(hasValue);
    if (value && typeof value === "object") return Object.values(value).some(hasValue);
    return false;
  };
  return ["links", "jobs", "edu", "projects", "skills", "certs", "refs"].some((key) => hasValue(resume[key]));
}

function replaceDocument(resume, density = "normal", { save: shouldSave = false } = {}) {
  replaceResume(resume);
  const nextDensity = ["normal", "compact", "relaxed"].includes(density) ? density : "normal";
  setDensity(nextDensity, { renderNow: false });
  initializeEditor();
  if (shouldSave) save();
}

window.applyResumeDocument = replaceDocument;

function resetTemplate() {
  if (!confirm("Discard all changes and reset this CV to a blank template?")) return;
  replaceDocument(createDefaultResume(), "normal", { save: true });
  showToast("CV reset and saved");
}

let _toastTimer = null;
function showToast(message, icon = "✓") {
  const toast = document.getElementById("toast");
  if (!toast) return;
  document.getElementById("toast-icon").textContent = icon;
  document.getElementById("toast-txt").textContent = message;
  toast.classList.add("show");
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => toast.classList.remove("show"), 2600);
}

function setViewMode(mode) {
  activeView = mode === "preview" ? "preview" : "form";
  document.body.classList.toggle("view-form", activeView === "form");
  document.body.classList.toggle("view-preview", activeView === "preview");
  document.querySelectorAll("[data-mode]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.mode === activeView));
  });
  if (activeView === "preview") {
    requestAnimationFrame(() => render(false));
  } else if (typeof adjustScale === "function") {
    requestAnimationFrame(adjustScale);
  }
}

function setStep(stepId, moveFocus = false) {
  if (!CV_STEPS.some(([id]) => id === stepId)) return;
  activeStep = stepId;
  document.querySelectorAll("[data-step-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.stepPanel !== stepId;
  });
  document.querySelectorAll("[data-step]").forEach((button) => {
    const selected = button.dataset.step === stepId;
    button.classList.toggle("active", selected);
    if (selected) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  });
  const select = document.getElementById("step-select");
  if (select) select.value = stepId;
  const index = CV_STEPS.findIndex(([id]) => id === stepId);
  const [, title, description] = CV_STEPS[index];
  document.getElementById("step-title").textContent = title;
  document.getElementById("step-description").textContent = description;
  document.getElementById("step-progress").textContent = `Step ${index + 1} of ${CV_STEPS.length}`;
  document.getElementById("step-back").disabled = index === 0;
  document.getElementById("step-next").textContent = index === CV_STEPS.length - 1 ? "Done" : "Continue";
  if (moveFocus) document.getElementById("step-title").focus();
}

function moveStep(offset) {
  const index = CV_STEPS.findIndex(([id]) => id === activeStep);
  const next = CV_STEPS[index + offset];
  if (next) setStep(next[0], true);
  else if (offset > 0) setViewMode("preview");
}

function updatePageNavigation() {
  const pages = document.querySelectorAll("#cv .cv-page");
  const count = pages.length;
  currentPreviewPage = count ? Math.min(Math.max(currentPreviewPage, 1), count) : 1;
  const label = document.getElementById("current-page");
  const previous = document.getElementById("page-prev");
  const next = document.getElementById("page-next");
  if (label) label.textContent = `${currentPreviewPage} / ${count || 1}`;
  if (previous) previous.disabled = currentPreviewPage <= 1;
  if (next) next.disabled = currentPreviewPage >= count;
}

function navigatePreviewPage(offset) {
  const pages = document.querySelectorAll("#cv .cv-page");
  currentPreviewPage = Math.min(Math.max(1, currentPreviewPage + offset), Math.max(1, pages.length));
  updatePageNavigation();
  const page = pages[currentPreviewPage - 1];
  if (page) {
    const panel = document.getElementById("preview-panel");
    panel.scrollBy({ top: page.getBoundingClientRect().top - panel.getBoundingClientRect().top, behavior: "smooth" });
  }
}

function setSyncStatus(state) {
  const badge = document.getElementById("sync-badge");
  const messages = {
    local: ["Local draft", "sync-pill-idle"],
    saving: ["Saving…", "sync-pill-saving"],
    synced: ["Synced", "sync-pill-ok"],
    offline: ["Offline", "sync-pill-offline"],
    conflict: ["Conflict", "sync-pill-offline"]
  };
  if (badge && messages[state]) {
    [badge.textContent, badge.className] = [messages[state][0], "sync-pill " + messages[state][1]];
  }
  const conflict = document.getElementById("conflict-banner");
  if (conflict) conflict.hidden = state !== "conflict";
}

function initializeEditor() {
  const fields = {
    "f-name": "name", "f-title": "title", "f-phone": "phone", "f-email": "email",
    "f-location": "location", "f-summary": "summary"
  };
  Object.entries(fields).forEach(([id, key]) => {
    const field = document.getElementById(id);
    field.value = D[key] || "";
    field.oninput = () => { D[key] = field.value; render(); };
  });
  const skills = document.getElementById("f-skills");
  skills.value = D.skills.join("\n");
  skills.oninput = () => { D.skills = skills.value.split("\n").map((value) => value.trim()).filter(Boolean); render(); };

  const projectTitle = document.getElementById("f-projects-title");
  const certTitle = document.getElementById("f-certs-title");
  projectTitle.value = D.sectionTitles.projects;
  certTitle.value = D.sectionTitles.certs;
  projectTitle.oninput = () => { D.sectionTitles.projects = projectTitle.value; render(); };
  certTitle.oninput = () => { D.sectionTitles.certs = certTitle.value; render(); };

  buildLinks();
  buildJobs();
  buildEdu();
  buildProj();
  buildCerts();
  buildRefs();
  render(false);
  setStep(activeStep);
}

function storeRemoteDocument(remoteDocument) {
  remoteBaselineRequired = false;
  window.document.body.classList.remove("needs-remote-baseline");
  window.document.getElementById("remote-baseline-setup").hidden = true;
  const document = remoteDocument.document;
  replaceDocument(document.resume, document.density, { save: false });
  const timestamp = remoteDocument.updatedAt || new Date().toISOString();
  localStorage.setItem("cv_data", JSON.stringify(D));
  localStorage.setItem("cv_last_synced_at", timestamp);
  localStorage.setItem("cv_local_updated_at", timestamp);
  setSyncStatus("synced");
}

function startFromLocalDraft() {
  const density = localStorage.getItem("cv_density") || "normal";
  replaceDocument(readLocalResume(), density, { save: false });
  setSyncStatus("offline");
}

function openOfflineEditor() {
  startFromLocalDraft();
  document.getElementById("auth-gate").hidden = true;
  document.getElementById("editor-shell").hidden = false;
  document.getElementById("app").hidden = false;
  document.getElementById("public-state").hidden = true;
  document.getElementById("preview-col").hidden = false;
  document.body.classList.remove("public-mode");
  document.getElementById("workspace-label").textContent = "Owner editor";
  setViewMode("form");
}

async function openEditor(remoteResult) {
  const local = readLocalResume();
  const localUpdatedAt = Date.parse(localStorage.getItem("cv_local_updated_at") || "") || 0;
  const lastSyncedAt = Date.parse(localStorage.getItem("cv_last_synced_at") || "") || 0;

  if (remoteResult.document) {
    const remoteUpdatedAt = Date.parse(remoteResult.updatedAt || "") || 0;
    const localHasContent = hasResumeContent(local);
    const localDiffers = JSON.stringify(local) !== JSON.stringify(normalizeResume(remoteResult.document.resume));
    const hasOfflineEdits = localHasContent && localUpdatedAt > 0 && localUpdatedAt > lastSyncedAt;
    const hasLegacyDraftConflict = localHasContent && lastSyncedAt <= 0 && localDiffers;
    if (hasOfflineEdits) {
      replaceDocument(local, localStorage.getItem("cv_density") || "normal", { save: false });
      if (remoteUpdatedAt > lastSyncedAt) {
        CVRemote.markConflict({ currentRevision: remoteResult.revision, updatedAt: remoteResult.updatedAt });
      } else {
        setSyncStatus("offline");
        CVRemote.queueSave({ version: 1, resume: D, density: localStorage.getItem("cv_density") || "normal" });
      }
    } else if (hasLegacyDraftConflict) {
      replaceDocument(local, localStorage.getItem("cv_density") || "normal", { save: false });
      CVRemote.markConflict({ currentRevision: remoteResult.revision, updatedAt: remoteResult.updatedAt });
    } else {
      storeRemoteDocument(remoteResult);
    }
  } else {
    replaceDocument(local, localStorage.getItem("cv_density") || "normal", { save: false });
    remoteBaselineRequired = true;
    setSyncStatus("local");
  }

  document.getElementById("auth-gate").hidden = true;
  document.getElementById("editor-shell").hidden = false;
  document.getElementById("app").hidden = false;
  document.getElementById("public-state").hidden = true;
  document.getElementById("preview-col").hidden = false;
  document.body.classList.remove("public-mode");
  document.getElementById("workspace-label").textContent = "Owner editor";
  setViewMode("form");
  setStep(activeStep);
  if (remoteBaselineRequired) {
    document.body.classList.add("needs-remote-baseline");
    document.getElementById("remote-baseline-setup").hidden = false;
  }
}

function initializeRemoteBaseline(resume, density) {
  if (!remoteBaselineRequired) return false;
  remoteBaselineRequired = false;
  document.body.classList.remove("needs-remote-baseline");
  document.getElementById("remote-baseline-setup").hidden = true;
  replaceDocument(resume, density, { save: false });
  setViewMode("form");
  setStep(activeStep);
  save();
  showToast("Private CV baseline imported and syncing");
  return true;
}
window.initializeRemoteBaseline = initializeRemoteBaseline;

function showGate(message = "") {
  document.getElementById("editor-shell").hidden = true;
  document.getElementById("auth-gate").hidden = false;
  const error = document.getElementById("gate-message");
  error.textContent = message;
  error.classList.toggle("error", !!message);
  const configured = CVRemote.isConfigured();
  const input = document.getElementById("passphrase");
  const submit = document.getElementById("gate-submit");
  input.disabled = !configured;
  submit.disabled = !configured;
  document.getElementById("gate-setup-note").hidden = configured;
  if (configured) input.focus();
}

async function editCV() {
  publicLoadId += 1;
  if (!CVRemote.hasSession()) {
    showGate();
    return;
  }
  try {
    await openEditor(await CVRemote.load());
  } catch (error) {
    if (error.status === 401 || !CVRemote.hasSession()) {
      showGate("Your saved session expired. Enter the access phrase again.");
      return;
    }
    openOfflineEditor();
    showToast("Opened the saved local draft while offline", "⚠");
  }
}

function returnToPublic() {
  CVRemote.logout().catch(() => {});
  document.getElementById("passphrase").value = "";
  loadPublicCV();
}

async function loadPublicCV() {
  const loadId = ++publicLoadId;
  const shell = document.getElementById("editor-shell");
  const app = document.getElementById("app");
  const state = document.getElementById("public-state");
  const preview = document.getElementById("preview-col");
  const title = document.getElementById("public-state-title");
  const message = document.getElementById("public-state-message");
  const retry = document.getElementById("public-retry");
  const status = document.getElementById("public-status");
  remoteBaselineRequired = false;
  document.body.classList.remove("needs-remote-baseline");
  document.getElementById("remote-baseline-setup").hidden = true;
  document.body.classList.add("public-mode");
  document.getElementById("workspace-label").textContent = "Read-only public preview";
  document.getElementById("auth-gate").hidden = true;
  shell.hidden = false;
  app.hidden = false;
  state.hidden = false;
  preview.hidden = true;
  retry.hidden = true;
  title.textContent = "Loading your CV";
  message.textContent = "Connecting to the published CV…";
  status.textContent = "Loading CV…";
  setViewMode("preview");
  try {
    const result = await CVPublic.load();
    if (loadId !== publicLoadId) return;
    const document = result.document;
    if (!document) {
      title.textContent = "This CV is not published yet";
      message.textContent = "The owner can sign in and import the existing CV baseline.";
      status.textContent = "Not published";
      return;
    }
    if (document.version !== 1 || !document.resume || typeof document.resume !== "object") {
      throw new Error("The published CV has an unsupported format.");
    }
    // Rendering the public CV must not overwrite the owner's local draft density.
    let ownerDensity = null;
    try { ownerDensity = localStorage.getItem("cv_density"); } catch {}
    // Pagination measures inside #preview-col, so it must be visible before rendering;
    // a hidden column measures every block as 0px and collapses the CV onto one page.
    state.hidden = true;
    preview.hidden = false;
    replaceDocument(document.resume, document.density, { save: false });
    try { if (ownerDensity) localStorage.setItem("cv_density", ownerDensity); } catch {}
    // Re-paginate once web fonts load; fallback-font metrics can shift page breaks.
    window.document.fonts?.ready.then(() => { if (loadId === publicLoadId) render(false); }).catch(() => {});
    status.textContent = "Public preview";
    setViewMode("preview");
  } catch (error) {
    if (loadId !== publicLoadId) return;
    title.textContent = "CV preview unavailable";
    message.textContent = error instanceof Error ? error.message : "Could not load the published CV.";
    retry.hidden = false;
    status.textContent = "Preview unavailable";
  }
}

async function unlockCV(event) {
  event?.preventDefault();
  const input = document.getElementById("passphrase");
  const submit = document.getElementById("gate-submit");
  const message = document.getElementById("gate-message");
  submit.disabled = true;
  message.classList.remove("error");
  message.textContent = "Checking access…";
  const phrase = input.value;
  input.value = "";
  try {
    await CVRemote.login(phrase);
    const remote = await CVRemote.load();
    await openEditor(remote);
  } catch (error) {
    if (CVRemote.hasSession()) {
      openOfflineEditor();
      showToast("Opened the saved local draft while offline", "⚠");
    } else {
      message.textContent = error.status === 401 && /access denied/i.test(error.message)
        ? "That access phrase was not accepted."
        : error.message;
      message.classList.add("error");
    }
  } finally {
    submit.disabled = !CVRemote.isConfigured();
    if (!document.getElementById("auth-gate").hidden) input.focus();
  }
}

async function reloadRemoteVersion() {
  if (!confirm("Replace this local draft with the latest remote CV? Export a backup first if you want to keep it.")) return;
  try {
    const remote = await CVRemote.load();
    if (remote.document) storeRemoteDocument(remote);
    else replaceDocument(createDefaultResume(), "normal", { save: false });
    setSyncStatus("synced");
    showToast("Latest remote CV loaded");
  } catch (error) {
    showToast(error.message, "⚠");
  }
}

function signOut() {
  window.closeAgentPanel?.();
  CVRemote.logout().catch(() => {});
  document.getElementById("passphrase").value = "";
  loadPublicCV();
}

function printCV() {
  const previousView = activeView;
  if (!sessionStorage.getItem("cv_pdf_link_tip")) {
    sessionStorage.setItem("cv_pdf_link_tip", "1");
    alert('For clickable links, choose "Save as PDF" in Chrome or Edge. Enable Background graphics if styles look incomplete.');
  }
  setViewMode("preview");
  const printNow = () => {
    render(false);
    window.focus();
    window.print();
    if (previousView === "form") setViewMode("form");
  };
  requestAnimationFrame(() => {
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(printNow).catch(printNow);
    else setTimeout(printNow, 300);
  });
}

CVRemote.onStatus((state) => {
  setSyncStatus(state);
  if (state === "locked") signOut();
});

async function bootstrap() {
  await loadPublicCV();
}

bootstrap();
