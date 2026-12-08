/* JSON backup import and export. Remote persistence lives in remote.js. */
(function (window) {
  function exportJSON() {
    const payload = {
      version: 1,
      updatedAt: new Date().toISOString(),
      density: localStorage.getItem("cv_density") || "normal",
      resume: window.D
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const name = D.name ? D.name.toLowerCase().replace(/\s+/g, "-") : "cv";
    link.href = url;
    link.download = name + "-backup.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    showToast("CV backup exported");
  }

  function importJSON(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        const resume = parsed && parsed.resume ? parsed.resume : parsed;
        if (!resume || typeof resume !== "object" || Array.isArray(resume)) {
          throw new Error("This file does not contain a CV document.");
        }
        if (window.initializeRemoteBaseline?.(resume, parsed.density || "normal")) return;
        window.applyResumeDocument(resume, parsed.density || "normal", { save: true });
        showToast("CV backup imported");
      } catch (error) {
        alert("Could not import this CV backup: " + error.message);
      }
    };
    reader.readAsText(file);
  }

  window.CVBackup = { exportJSON, importJSON };
})(window);
