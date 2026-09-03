// popup.js — opens on toolbar click, asks the service worker to copy the JD
// on the active tab, shows the outcome, and closes itself on success.

(() => {
  const $ = (id) => document.getElementById(id);

  if (/Mac/.test(navigator.platform)) {
    $("hint").innerHTML =
      "<kbd>⌘</kbd>+<kbd>Shift</kbd>+<kbd>J</kbd> copies without this popup";
  }
  $("settings").addEventListener("click", () =>
    chrome.runtime.openOptionsPage(),
  );

  function show(state, msg, detail) {
    $("dot").className = "dot " + state;
    $("msg").textContent = msg;
    $("detail").innerHTML = detail || "";
  }

  const esc = (s) =>
    String(s || "").replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
    );

  chrome.runtime.sendMessage({ type: "copy" }, (r) => {
    if (chrome.runtime.lastError || !r) {
      show(
        "err",
        "Couldn't reach Magpie",
        esc(chrome.runtime.lastError?.message),
      );
      return;
    }
    if (r.ok) {
      const who = [r.title, r.company].filter(Boolean).map(esc).join(" · ");
      const meta =
        `${r.chars.toLocaleString()} chars via ${esc(r.source)}` +
        (r.warnings && r.warnings.length
          ? ` · <b>check settings:</b> ${esc(r.warnings.join("; "))}`
          : "");
      show("ok", "JD copied ✓", (who ? `<b>${who}</b><br>` : "") + meta);
      if (!(r.warnings && r.warnings.length))
        setTimeout(() => window.close(), 1600);
    } else if (r.soft) {
      show("soft", "Nothing to copy yet", esc(r.error));
    } else {
      show("err", "Nothing copied", esc(r.error));
    }
  });
})();
