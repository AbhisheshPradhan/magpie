// content.js — runs in every frame of configured sites (manifest) and is also
// injected on demand by background.js into whatever tab the shortcut / context
// menu fired on. Everything is guarded so double-injection is a no-op.

(() => {
  if (window.__magpie) return;
  const M = globalThis.Magpie;

  let cfg = null;
  async function getCfg() {
    if (!cfg) cfg = await M.loadConfig();
    return cfg;
  }
  try {
    chrome.storage.onChanged.addListener((_, area) => {
      if (area === "sync") {
        cfg = null;
        scheduleInject();
      }
    });
  } catch (e) {
    /* storage unavailable in this context */
  }

  // ------------------------------------------------------------- clipboard

  async function writeClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch (e) {
      // Fall through to execCommand (older path, still works with clipboardWrite).
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText =
      "position:fixed;top:0;left:0;opacity:0;pointer-events:none;";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } finally {
      ta.remove();
    }
    if (!ok) throw new Error("clipboard write blocked");
  }

  // ------------------------------------------------------------------ copy

  // Extract + format + copy. Never throws; returns a result object so the
  // caller (button click or background) decides how to surface it.
  async function copy() {
    const c = await getCfg();
    const host = M.siteFor(c, location.hostname, location.pathname);
    let data;
    try {
      data = M.extract(c);
    } catch (e) {
      return {
        ok: false,
        code: e.code || "failed",
        error: e.message,
        notes: e.notes || [],
        site: host,
        frame: location.href,
      };
    }
    const text = M.render(c.template, data);
    try {
      await writeClipboard(text);
    } catch (e) {
      return {
        ok: false,
        error: "Clipboard write failed: " + e.message,
        site: host,
        frame: location.href,
      };
    }
    if (data.warnings.length)
      console.warn("[magpie]", data.warnings.join("; "));
    if (data.notes.length) console.info("[magpie]", data.notes.join("; "));
    flash(
      true,
      data.warnings.length ? "Copied ✓ · check settings" : "Copied ✓",
    );
    return {
      ok: true,
      chars: text.length,
      source: data.source,
      title: data.title,
      company: data.company,
      warnings: data.warnings,
      site: host,
      frame: location.href,
    };
  }

  // Called by background when no frame succeeded. `soft` = nothing wrong
  // with the extension, just nothing to copy here (no job open, no selection).
  function fail(message, soft) {
    const msg = message || "Extraction failed — check settings.";
    (soft ? console.info : console.warn)("[magpie]", msg);
    if (!flash(soft ? "soft" : false, soft ? "Open a job first" : msg))
      toast(msg, soft);
  }

  // -------------------------------------------------------------- feedback

  function getButton() {
    const host = document.querySelector("[data-magpie]");
    return host && host.shadowRoot
      ? host.shadowRoot.querySelector("button")
      : null;
  }

  let flashTimer = null;
  // state: true (copied), "soft" (nothing to copy here), false (real failure)
  function flash(state, label) {
    const btn = getButton();
    if (!btn) return false;
    const text = btn.querySelector("span") || btn; // keep the <kbd> hint
    clearTimeout(flashTimer);
    const ok = state === true;
    text.textContent = ok || state === "soft" ? label : "Failed — check settings";
    btn.title = label;
    btn.className = ok ? "ok" : state === "soft" ? "soft" : "err";
    flashTimer = setTimeout(
      () => {
        text.textContent = "Copy JD";
        btn.title = "Copy JD (Ctrl+Shift+J)";
        btn.className = "";
      },
      ok ? 1500 : 2500,
    );
    return true;
  }

  // Only used when there's no button on the page to flash (shortcut / context
  // menu on a page without an injected button).
  function toast(msg, soft) {
    if (window !== window.top) return;
    document.querySelectorAll("[data-magpie-toast]").forEach((n) => n.remove());
    const host = document.createElement("div");
    host.setAttribute("data-magpie-toast", "");
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>
      div{position:fixed;top:16px;right:16px;z-index:2147483647;max-width:360px;padding:10px 14px;
        font:500 13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:#fff;background:${soft ? "#334155" : "#b91c1c"};
        border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.25)}
    </style><div>${soft ? "" : "Magpie: "}${escapeHtml(msg)}</div>`;
    document.documentElement.appendChild(host);
    setTimeout(() => host.remove(), 3500);
  }

  function escapeHtml(s) {
    return String(s).replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
    );
  }

  // ---------------------------------------------------------------- button

  // Cheap check: does the description node exist? Not full extraction.
  function probe(site) {
    return !!M.queryFirst(site.description);
  }

  // Floating pill, fixed bottom-centre. Same on every job board; nothing to
  // measure or anchor to, and pane swaps can't destroy it.
  function makeButton() {
    const host = document.createElement("div");
    host.setAttribute("data-magpie", "");
    host.style.cssText =
      "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483646;margin:0;padding:0;";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>
      button{all:initial;box-sizing:border-box;display:inline-flex;align-items:center;gap:8px;
        height:44px;padding:0 18px;border-radius:999px;background:#0f766e;color:#fff;cursor:pointer;
        font:600 14px/1 system-ui,-apple-system,"Segoe UI",sans-serif;white-space:nowrap;user-select:none;
        box-shadow:0 4px 14px rgba(0,0,0,.22),0 0 0 1px rgba(255,255,255,.35) inset;
        transition:background .15s,transform .15s,box-shadow .15s}
      button:hover{background:#115e59;transform:translateY(-1px);box-shadow:0 6px 18px rgba(0,0,0,.28)}
      button:active{transform:translateY(0)}
      button:focus-visible{outline:2px solid #14b8a6;outline-offset:3px}
      button.ok{background:#15803d}
      button.err{background:#b91c1c}
      button.soft{background:#334155}
      kbd{font:500 11px/1 ui-monospace,Menlo,monospace;opacity:.75;padding:3px 5px;border-radius:5px;
        background:rgba(255,255,255,.18)}
    </style><button type="button" title="Copy JD (Ctrl+Shift+J)"><span>Copy JD</span><kbd>${
      /Mac/.test(navigator.platform) ? "⌘⇧J" : "Ctrl⇧J"
    }</kbd></button>`;
    // Modal dialogs (Seek's job description) close on a press outside them;
    // keep the press from reaching the page so the dialog is still open when
    // the click extracts from it.
    for (const type of ["pointerdown", "mousedown", "touchstart"])
      root
        .querySelector("button")
        .addEventListener(type, (e) => e.stopPropagation());
    root.querySelector("button").addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const r = await copy();
      if (!r.ok) fail(r.error, r.code === "no-job" || r.code === "no-site");
    });
    return host;
  }

  // Idempotent: returns true if a button is present after the call.
  function inject() {
    if (!cfg) return false;
    const hostKey = M.siteFor(cfg, location.hostname, location.pathname);
    const existing = document.querySelector("[data-magpie]");
    if (!hostKey) {
      // SPA navigated out of the site's path (LinkedIn /jobs/ -> /feed/).
      if (existing) existing.remove();
      return false;
    }
    const site = cfg.sites[hostKey];
    if (existing) {
      if (existing.isConnected) return true;
      existing.remove();
    }
    if (!probe(site)) return false;
    (document.body || document.documentElement).appendChild(makeButton());
    return true;
  }

  // Re-inject on pane swaps: Indeed's SERP replaces the right pane without a
  // navigation. Observe a stable ancestor, debounce, re-run idempotent inject.
  let injectTimer = null;
  function scheduleInject() {
    clearTimeout(injectTimer);
    injectTimer = setTimeout(async () => {
      await getCfg();
      inject();
    }, 100);
  }

  async function start() {
    await getCfg();
    // Hostname-only check here: the path can change later without a reload.
    if (!M.siteFor(cfg, location.hostname)) return;
    // Retry a few times: the pane may not have rendered yet.
    for (const delay of [0, 500, 1500, 3000]) {
      setTimeout(() => {
        if (!inject()) {
          /* observer will retry on next mutation */
        }
      }, delay);
    }
    const target = document.body || document.documentElement;
    new MutationObserver((muts) => {
      // Ignore mutations we caused ourselves.
      for (const m of muts) {
        const n = m.target;
        if (
          n &&
          n.nodeType === 1 &&
          (n.hasAttribute("data-magpie") ||
            n.closest("[data-magpie],[data-magpie-toast]"))
        )
          continue;
        scheduleInject();
        return;
      }
    }).observe(target, { childList: true, subtree: true });
  }

  window.__magpie = { copy, fail };

  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
