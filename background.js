// background.js — service worker. Three entry points (toolbar popup,
// context menu, keyboard command) all call run(tabId), which runs
// window.__magpie.copy() in every frame of the tab, flashes a badge on the
// icon, and reports failure to the top frame if no frame succeeded.

importScripts("extract.js");

const MENU_ID = "magpie-copy-jd";
const FALLBACK_ERROR = "Extraction failed — check settings.";

async function hostPatterns() {
  const cfg = await Magpie.loadConfig();
  return Object.keys(cfg.sites).map(
    (h) => `*://*.${h}${cfg.sites[h].path || "/"}*`,
  );
}

// Rebuilds are chained: onInstalled and a storage change can fire together,
// and two interleaved removeAll/create pairs would create the id twice.
let menuQueue = Promise.resolve();
function rebuildMenu() {
  menuQueue = menuQueue.then(async () => {
    const patterns = await hostPatterns();
    await chrome.contextMenus.removeAll();
    await new Promise((resolve) =>
      chrome.contextMenus.create(
        {
          id: MENU_ID,
          title: "Copy JD",
          contexts: ["page", "selection"],
          documentUrlPatterns: patterns,
        },
        () => {
          if (chrome.runtime.lastError)
            console.warn("[magpie] menu:", chrome.runtime.lastError.message);
          resolve();
        },
      ),
    );
  });
  return menuQueue;
}

chrome.runtime.onInstalled.addListener(rebuildMenu);
chrome.runtime.onStartup.addListener(rebuildMenu);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && changes.overrides) rebuildMenu();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_ID && tab && tab.id != null) run(tab.id);
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "copy-jd") return;
  const id = tab && tab.id != null ? tab.id : await activeTabId();
  if (id != null) run(id);
});

// The toolbar popup asks us to copy and shows the result.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== "copy") return false;
  (async () => {
    const id = await activeTabId();
    if (id == null) return sendResponse({ ok: false, error: "No active tab." });
    sendResponse(await run(id));
  })();
  return true; // async sendResponse
});

async function activeTabId() {
  const [tab] = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true,
  });
  return tab ? tab.id : null;
}

async function exec(tabId, allFrames, opts) {
  try {
    return await chrome.scripting.executeScript({
      target: { tabId, allFrames },
      ...opts,
    });
  } catch (e) {
    if (allFrames) return exec(tabId, false, opts); // some frames not injectable; try top only
    throw e;
  }
}

async function run(tabId) {
  try {
    // Ensure the scripts exist in every frame (no-op where the manifest
    // content script already ran; needed for non-configured hosts via activeTab).
    await exec(tabId, true, { files: ["extract.js", "content.js"] });

    const results = await exec(tabId, true, {
      func: () =>
        window.__magpie
          ? window.__magpie.copy()
          : { ok: false, error: "not loaded" },
    });
    const outcomes = results.map((r) => r && r.result).filter(Boolean);
    const win = outcomes.find((o) => o.ok);
    if (win) {
      console.info("[magpie] copied", win);
      badge(tabId, "✓", "#15803d");
      return win;
    }
    const { error, soft } = pickError(outcomes);
    (soft ? console.info : console.warn)("[magpie] nothing copied", outcomes);
    badge(tabId, soft ? "·" : "!", soft ? "#64748b" : "#b91c1c");
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (m, s) => window.__magpie && window.__magpie.fail(m, s),
      args: [error, soft],
    });
    return { ok: false, error, soft };
  } catch (e) {
    console.warn("[magpie] cannot run on this tab:", e.message);
    badge(tabId, "!", "#b91c1c");
    return {
      ok: false,
      error: `Can't run on this page (${e.message}). Chrome pages and the Web Store are off-limits.`,
    };
  }
}

// Brief badge on the toolbar icon so the shortcut and context menu also get
// visible feedback without a popup.
function badge(tabId, text, color) {
  try {
    chrome.action.setBadgeBackgroundColor({ tabId, color });
    chrome.action.setBadgeTextColor({ tabId, color: "#ffffff" });
    chrome.action.setBadgeText({ tabId, text });
    setTimeout(() => chrome.action.setBadgeText({ tabId, text: "" }), 2000);
  } catch (e) {
    /* tab may be gone */
  }
}

// Prefer an outcome from a frame that had site config (most specific), else
// the first real error, else the generic message. Soft outcomes (no job open,
// nothing selected) keep their friendly wording as-is.
function pickError(outcomes) {
  const real = outcomes.filter((o) => o.error && o.error !== "not loaded");
  const pick = real.find((o) => o.site) || real[0];
  if (!pick) return { error: FALLBACK_ERROR, soft: false };
  const soft = pick.code === "no-job" || pick.code === "no-site";
  return {
    error: soft ? pick.error : `${FALLBACK_ERROR} (${pick.error})`,
    soft,
  };
}
