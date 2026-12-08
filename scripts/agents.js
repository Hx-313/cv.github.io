/* Owner-only MCP key management and AI edit proposal review. */
(function (window) {
  const overlay = () => document.getElementById("agent-overlay");
  const message = (text, error = false) => {
    const node = document.getElementById("agent-panel-message");
    node.textContent = text || "";
    node.classList.toggle("error", error);
  };

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function valueText(value) {
    return typeof value === "string" ? value : JSON.stringify(value ?? "");
  }

  function pathValue(source, path) {
    return path.split(".").reduce((value, part) => {
      if (value == null) return undefined;
      return Array.isArray(value) ? value[Number(part)] : value[part];
    }, source);
  }

  function renderKeys(keys) {
    const list = document.getElementById("agent-key-list");
    list.replaceChildren();
    if (!keys.length) {
      list.append(element("div", "agent-empty", "No agent keys yet."));
      return;
    }
    keys.forEach((key) => {
      const row = element("div", "agent-key-row");
      const meta = element("div", "agent-key-meta");
      meta.append(element("strong", "", key.label));
      const created = new Date(key.created_at).toLocaleString();
      const used = key.last_used_at ? new Date(key.last_used_at).toLocaleString() : "Never used";
      meta.append(element("span", "", `${key.revoked_at ? "Revoked" : "Active"} · created ${created} · last used ${used}`));
      row.append(meta);
      if (!key.revoked_at) {
        const revoke = element("button", "agent-revoke", "Revoke");
        revoke.type = "button";
        revoke.addEventListener("click", () => revokeAgentKey(key.id, key.label));
        row.append(revoke);
      }
      list.append(row);
    });
  }

  function renderProposals(proposals, currentDocument, currentRevision) {
    const list = document.getElementById("agent-proposal-list");
    list.replaceChildren();
    if (!proposals.length) {
      list.append(element("div", "agent-empty", "No AI proposals are waiting for review."));
      return;
    }
    proposals.forEach((proposal) => {
      const card = element("article", "proposal-card");
      const stale = proposal.status === "stale" || Number(proposal.base_revision) !== Number(currentRevision);
      card.dataset.status = stale ? "stale" : "pending";
      const meta = element("div", "proposal-meta");
      meta.append(element("strong", "", `${proposal.agent_label} · revision ${proposal.base_revision}${stale ? " · stale" : ""}`));
      meta.append(element("span", "", new Date(proposal.created_at).toLocaleString()));
      card.append(meta);
      card.append(element("p", "proposal-rationale", proposal.rationale));

      const changes = element("div", "proposal-changes");
      (Array.isArray(proposal.changes) ? proposal.changes : []).forEach((change) => {
        const row = element("div", "proposal-change");
        row.append(element("strong", "", change.path));
        row.append(element("span", "", `${valueText(pathValue(currentDocument?.resume || {}, change.path))}  →  ${valueText(change.value)}`));
        try {
          const source = new URL(change.sourceUrl);
          if (["http:", "https:"].includes(source.protocol)) {
            const link = element("a", "", "Source");
            link.href = source.href;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            row.append(link);
          }
        } catch {}
        changes.append(row);
      });
      card.append(changes);

      const sources = element("div", "proposal-sources");
      (Array.isArray(proposal.sources) ? proposal.sources : []).forEach((source) => {
        try {
          const url = new URL(source);
          if (!(["http:", "https:"].includes(url.protocol))) return;
          const link = element("a", "", url.href);
          link.href = url.href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          sources.append(link);
        } catch {}
      });
      card.append(sources);

      const actions = element("div", "proposal-actions");
      const reject = element("button", "ai-btn ai-btn-ghost", "Reject");
      reject.type = "button";
      reject.addEventListener("click", () => reviewProposal(proposal.id, "reject"));
      actions.append(reject);
      if (!stale) {
        const approve = element("button", "ai-btn ai-btn-primary", "Approve and save");
        approve.type = "button";
        approve.addEventListener("click", () => reviewProposal(proposal.id, "approve"));
        actions.append(approve);
      }
      card.append(actions);
      list.append(card);
    });
  }

  async function refreshAgentPanel() {
    message("Loading keys and proposals…");
    try {
      const [keyResult, proposalResult] = await Promise.all([CVRemote.listAgentKeys(), CVRemote.listProposals()]);
      renderKeys(keyResult.keys || []);
      renderProposals(proposalResult.proposals || [], proposalResult.currentDocument, proposalResult.currentRevision || 0);
      message("");
    } catch (error) {
      message(error.message || "Could not load agent settings.", true);
    }
  }

  function openAgentPanel() {
    if (!CVRemote.hasSession()) return editCV();
    const config = window.CV_SUPABASE_CONFIG || {};
    const endpoint = config.url ? `${config.url.replace(/\/$/, "")}/functions/v1/cv-mcp/mcp` : "Supabase URL is not configured";
    document.getElementById("agent-mcp-url").textContent = endpoint;
    overlay().classList.add("open");
    document.getElementById("agent-label").focus();
    refreshAgentPanel();
  }

  function closeAgentPanel() {
    overlay().classList.remove("open");
    dismissAgentKey();
    message("");
  }

  async function createAgentKey(event) {
    event?.preventDefault();
    const input = document.getElementById("agent-label");
    const label = input.value.trim();
    if (!label) return;
    const button = event?.submitter;
    if (button) button.disabled = true;
    try {
      const result = await CVRemote.createAgentKey(label);
      document.getElementById("agent-token").value = result.token;
      document.getElementById("agent-token-card").hidden = false;
      input.value = "";
      message("The key has been created. Copy it now; it will not be shown again.");
      await refreshAgentPanel();
    } catch (error) {
      message(error.message || "Could not create the agent key.", true);
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function copyAgentKey() {
    const input = document.getElementById("agent-token");
    input.select();
    try {
      await navigator.clipboard.writeText(input.value);
      message("Key copied. Store it in your AI client’s secret settings.");
    } catch {
      message("Key selected. Copy it and store it in your AI client’s secret settings.");
    }
  }

  function dismissAgentKey() {
    const input = document.getElementById("agent-token");
    if (input) input.value = "";
    const card = document.getElementById("agent-token-card");
    if (card) card.hidden = true;
  }

  async function revokeAgentKey(id, label) {
    if (!confirm(`Revoke the key for “${label}”? Any AI client using it will lose access.`)) return;
    try {
      await CVRemote.revokeAgentKey(id);
      message("Key revoked.");
      await refreshAgentPanel();
    } catch (error) {
      message(error.message || "Could not revoke the key.", true);
    }
  }

  async function reviewProposal(id, decision) {
    if (decision === "approve" && !confirm("Approve these changes and save them to the public CV?")) return;
    try {
      const result = await CVRemote.reviewProposal(id, decision);
      if (decision === "approve") {
        storeRemoteDocument({ document: result.document, revision: result.revision, updatedAt: result.updatedAt });
        showToast("AI proposal approved and saved");
      } else {
        message("Proposal rejected.");
      }
      await refreshAgentPanel();
    } catch (error) {
      await refreshAgentPanel();
      if (error.status === 409 && error.details?.status === "stale") message("This proposal is based on an older CV version. It was marked stale; ask the AI to refresh the CV and propose again.", true);
      else if (error.status === 409) message("This proposal has already been reviewed.", true);
      else message(error.message || "Could not review this proposal.", true);
    }
  }

  window.openAgentPanel = openAgentPanel;
  window.closeAgentPanel = closeAgentPanel;
  window.createAgentKey = createAgentKey;
  window.copyAgentKey = copyAgentKey;
  window.dismissAgentKey = dismissAgentKey;
})(window);
