/* Base CV and role CVs: open, create and delete role CVs, move chosen sections into the base,
   and restore an earlier base. The base is the CV on the public link; role CVs stay private. */
(function (root) {
  const SECTION_LABELS = Object.freeze({
    header: "Name and contact",
    summary: "Summary",
    jobs: "Experience",
    edu: "Education",
    projects: "Projects",
    skills: "Skills",
    certs: "Certifications",
    refs: "References",
  });

  const TEXT = Object.freeze({
    base: "Base CV",
    editing: "Editing: ",
    baseNote: "Shown on your public link. AI proposals apply here.",
    baseChanged: "The base CV changed since this copy was made.",
    updated: "Updated ",
    open: "Open",
    isOpen: "Open now",
    move: "Move to base…",
    moveSelected: "Move selected to base",
    selectAll: "Select all",
    remove: "Delete",
    restore: "Restore",
    none: "No role CVs yet. Create one to tailor your CV for a role without changing the base.",
    noHistory: "No earlier base versions yet.",
    loading: "Loading CVs…",
    unsaved: "Wait until your edits are saved (the badge shows Synced), then try again.",
    pickSection: "Choose at least one section to move.",
    stale: "The base CV changed meanwhile. The list is refreshed; try again.",
    confirmDelete: (name) => `Delete the role CV "${name}"? This cannot be undone.`,
    confirmMove: (name) => `Copy the selected sections of "${name}" into the base CV? The current base is saved in Base history first.`,
    confirmRestore: "Replace the base CV with this earlier version? The current base is saved in Base history first.",
    moved: "Base CV updated. The previous version is in Base history.",
    restored: "Base CV restored",
    opened: (name) => `Opened ${name}`,
  });

  function workspaceLabel(active) {
    return TEXT.editing + (active ? active.name : TEXT.base);
  }

  function baseChangedSince(variant, baseRevision) {
    return Number(variant.base_revision) < Number(baseRevision);
  }

  function snapshotTitle(snapshot) {
    return snapshot.reason === "migrate" && snapshot.source_name
      ? `Before moving sections from ${snapshot.source_name}`
      : "Before a restore";
  }

  if (typeof module !== "undefined") module.exports = { SECTION_LABELS, workspaceLabel, baseChangedSince, snapshotTitle };
  if (typeof document === "undefined") return;

  const el = (...args) => makeElement(...args);
  const byId = (id) => document.getElementById(id);
  let baseRevision = 0;

  function message(text = "", isError = false) {
    const node = byId("cv-panel-message");
    node.textContent = text;
    node.classList.toggle("error", isError);
  }

  function updateLabel() {
    byId("workspace-label").textContent = workspaceLabel(CVRemote.activeVariant());
  }

  function button(label, className, onClick, disabled = false) {
    const node = el("button", "ai-btn " + className, label);
    node.type = "button";
    node.disabled = disabled;
    node.addEventListener("click", onClick);
    return node;
  }

  /* Runs a change that needs every edit saved first; reports failures in the panel. */
  async function guarded(task) {
    if (CVRemote.hasUnsavedChanges()) return message(TEXT.unsaved, true);
    try {
      await task();
    } catch (error) {
      if (error.status === 409 && error.details?.status === "stale") {
        message(TEXT.stale, true);
        return refresh(false);
      }
      message(error.message || "Something went wrong.", true);
      if (error.status === 404) refresh(false);
    }
  }

  async function show(result, name) {
    storeRemoteDocument(result);
    updateLabel();
    showToast(TEXT.opened(name));
  }

  function openCv(variant) {
    return guarded(async () => {
      await show(await CVRemote.openVariant(variant), variant ? variant.name : TEXT.base);
      closeCvPanel();
    });
  }

  async function reloadBaseIfOpen() {
    if (!CVRemote.activeVariant()) storeRemoteDocument(await CVRemote.load());
  }

  function sectionPicker(variant) {
    const box = el("fieldset", "cv-move");
    box.append(el("legend", "", TEXT.move.replace("…", "")));
    const all = el("label", "cv-move-all");
    const allBox = el("input");
    allBox.type = "checkbox";
    all.append(allBox, document.createTextNode(" " + TEXT.selectAll));
    box.append(all);
    const boxes = Object.entries(SECTION_LABELS).map(([key, label]) => {
      const row = el("label");
      const input = el("input");
      input.type = "checkbox";
      input.value = key;
      row.append(input, document.createTextNode(" " + label));
      box.append(row);
      return input;
    });
    allBox.addEventListener("change", () => boxes.forEach((input) => { input.checked = allBox.checked; }));
    box.append(button(TEXT.moveSelected, "ai-btn-primary", () => guarded(async () => {
      const sections = boxes.filter((input) => input.checked).map((input) => input.value);
      if (!sections.length) return message(TEXT.pickSection, true);
      if (!confirm(TEXT.confirmMove(variant.name))) return;
      await CVRemote.migrateVariant(variant.id, sections, baseRevision);
      await reloadBaseIfOpen();
      showToast(TEXT.moved);
      await refresh();
    })));
    return box;
  }

  function cvRow(variant, active) {
    const row = el("article", "cv-row");
    const isOpen = variant ? active?.id === variant.id : !active;
    const info = el("div", "cv-row-info");
    info.append(el("strong", "", variant ? variant.name : TEXT.base));
    if (!variant) info.append(el("span", "", TEXT.baseNote));
    else {
      info.append(el("span", "", TEXT.updated + new Date(variant.updated_at).toLocaleString()));
      if (baseChangedSince(variant, baseRevision)) info.append(el("span", "cv-row-flag", TEXT.baseChanged));
    }
    const actions = el("div", "cv-row-actions");
    actions.append(button(isOpen ? TEXT.isOpen : TEXT.open, "ai-btn-ghost", () => openCv(variant), isOpen));
    if (variant) {
      actions.append(button(TEXT.move, "ai-btn-ghost", () => {
        const existing = row.querySelector(".cv-move");
        if (existing) existing.remove();
        else row.append(sectionPicker(variant));
      }));
      actions.append(button(TEXT.remove, "ai-btn-ghost", () => guarded(async () => {
        if (!confirm(TEXT.confirmDelete(variant.name))) return;
        const wasOpen = isOpen;
        await CVRemote.deleteVariant(variant.id);
        if (wasOpen) await show(await CVRemote.load(), TEXT.base);
        await refresh();
      })));
    }
    row.append(info, actions);
    return row;
  }

  function historyRow(snapshot) {
    const row = el("article", "cv-row");
    const info = el("div", "cv-row-info");
    info.append(el("strong", "", snapshotTitle(snapshot)), el("span", "", new Date(snapshot.created_at).toLocaleString()));
    const actions = el("div", "cv-row-actions");
    actions.append(button(TEXT.restore, "ai-btn-ghost", () => guarded(async () => {
      if (!confirm(TEXT.confirmRestore)) return;
      await CVRemote.restoreBaseSnapshot(snapshot.id, baseRevision);
      await reloadBaseIfOpen();
      showToast(TEXT.restored);
      await refresh();
    })));
    row.append(info, actions);
    return row;
  }

  async function refresh(clearMessage = true) {
    if (clearMessage) message(TEXT.loading);
    try {
      const [{ variants = [], baseRevision: revision = 0 }, { snapshots = [] }] =
        await Promise.all([CVRemote.listVariants(), CVRemote.listBaseSnapshots()]);
      baseRevision = revision;
      const active = CVRemote.activeVariant();
      const list = byId("cv-variant-list");
      list.replaceChildren(cvRow(null, active), ...variants.map((variant) => cvRow(variant, active)));
      if (!variants.length) list.append(el("div", "agent-empty", TEXT.none));
      const history = byId("cv-history-list");
      history.replaceChildren(...snapshots.map(historyRow));
      if (!snapshots.length) history.append(el("div", "agent-empty", TEXT.noHistory));
      if (clearMessage) message("");
    } catch (error) {
      message(error.message || "Could not load your CVs.", true);
    }
  }

  function openCvPanel() {
    if (!CVRemote.hasSession()) return editCV();
    byId("cv-overlay").classList.add("open");
    byId("cv-title").focus();
    refresh();
  }

  function closeCvPanel() {
    byId("cv-overlay").classList.remove("open");
    message("");
  }

  function createRoleCv(event) {
    event.preventDefault();
    const input = byId("cv-new-name");
    return guarded(async () => {
      const { variant } = await CVRemote.createVariant(input.value);
      input.value = "";
      await openCv(variant);
    });
  }

  root.CVVariants = { updateLabel };
  root.openCvPanel = openCvPanel;
  root.closeCvPanel = closeCvPanel;
  root.createRoleCv = createRoleCv;
})(typeof window !== "undefined" ? window : globalThis);
