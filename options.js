// options.js — edits overrides only. Defaults live in extract.js; storage
// holds just what differs, merged at read time by Magpie.mergeConfig.

(() => {
  const M = globalThis.Magpie;
  const FIELD_HELP = {
    title: "job title",
    company: "employer name",
    location: "city / remote",
    description: "the JD body (required)",
  };

  let overrides = {};
  const $ = (sel, root) => (root || document).querySelector(sel);

  // ---------------------------------------------------------------- storage

  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      prune();
      await chrome.storage.sync.set({ overrides });
      const s = $("#status");
      s.classList.add("show");
      setTimeout(() => s.classList.remove("show"), 1200);
    }, 300);
  }

  // Drop empty containers so storage only ever holds real changes.
  function prune() {
    if (overrides.sites) {
      for (const [host, site] of Object.entries(overrides.sites)) {
        if (site === null) continue;
        for (const f of Object.keys(site))
          if (!Array.isArray(site[f])) delete site[f];
        if (Object.keys(site).length === 0 && M.DEFAULTS.sites[host])
          delete overrides.sites[host];
      }
      if (Object.keys(overrides.sites).length === 0) delete overrides.sites;
    }
    if (
      overrides.template === M.DEFAULTS.template ||
      overrides.template === undefined
    )
      delete overrides.template;
  }

  function setField(host, field, lines) {
    overrides.sites = overrides.sites || {};
    overrides.sites[host] = overrides.sites[host] || {};
    const def = (M.DEFAULTS.sites[host] || {})[field] || [];
    if (lines === null || sameList(lines, def))
      delete overrides.sites[host][field];
    else overrides.sites[host][field] = lines;
    save();
  }

  const sameList = (a, b) =>
    a.length === b.length && a.every((x, i) => x === b[i]);
  const parseLines = (text) =>
    text
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);

  // ------------------------------------------------------------------ render

  function render() {
    const cfg = M.mergeConfig(overrides);
    const container = $("#sites");
    container.textContent = "";
    for (const host of Object.keys(cfg.sites).sort())
      container.appendChild(renderSite(host, cfg.sites[host]));

    const tpl = $("#template");
    tpl.value = cfg.template;
    tpl.classList.toggle("overridden", cfg.template !== M.DEFAULTS.template);
  }

  function renderSite(host, site) {
    const node = $("#site-tpl").content.firstElementChild.cloneNode(true);
    $(".host", node).textContent = host;
    const isDefault = !!M.DEFAULTS.sites[host];
    const o = (overrides.sites || {})[host];
    $(".site-pill", node).hidden = !(o && Object.keys(o).length);
    const rm = $(".remove-site", node);
    rm.textContent = isDefault ? "Reset site" : "Remove site";
    rm.addEventListener("click", () => {
      overrides.sites = overrides.sites || {};
      if (isDefault) delete overrides.sites[host];
      else overrides.sites[host] = null;
      save();
      render();
    });
    const fields = $(".fields", node);
    for (const f of M.FIELDS) fields.appendChild(renderField(host, f, site[f]));
    return node;
  }

  function renderField(host, field, selectors) {
    const node = $("#field-tpl").content.firstElementChild.cloneNode(true);
    $(".name", node).textContent = field;
    $(".desc", node).textContent = FIELD_HELP[field] || "";
    const ta = $("textarea", node);
    const def = (M.DEFAULTS.sites[host] || {})[field] || [];
    ta.value = selectors.join("\n");
    ta.rows = Math.max(2, selectors.length);
    ta.classList.toggle("overridden", !sameList(selectors, def));
    ta.addEventListener("input", () => {
      const lines = parseLines(ta.value);
      ta.classList.toggle("overridden", !sameList(lines, def));
      setField(host, field, lines);
    });
    const reset = $(".reset", node);
    reset.hidden = !M.DEFAULTS.sites[host];
    reset.addEventListener("click", () => {
      ta.value = def.join("\n");
      ta.classList.remove("overridden");
      setField(host, field, null);
    });
    const result = $(".result", node);
    $(".test", node).addEventListener("click", () =>
      testOnTab(host, parseLines(ta.value), result),
    );
    return node;
  }

  // ------------------------------------------------------------ test on tab

  async function findTab(host) {
    let tabs = [];
    try {
      tabs = await chrome.tabs.query({ url: [`*://*.${host}/*`] });
    } catch (e) {
      /* no permission to filter by url */
    }
    if (!tabs.length) {
      const active = await chrome.tabs.query({ active: true });
      tabs = active.filter(
        (t) =>
          t.url &&
          /^https?:/.test(t.url) &&
          M.siteFor({ sites: { [host]: 1 } }, new URL(t.url).hostname),
      );
    }
    tabs.sort(
      (a, b) =>
        b.active - a.active || (b.lastAccessed || 0) - (a.lastAccessed || 0),
    );
    return tabs[0] || null;
  }

  // Runs in the page: try each selector, return the first hit (first 200 chars).
  function probeSelectors(selectors) {
    for (const s of selectors) {
      let el;
      try {
        el = document.querySelector(s);
      } catch (e) {
        return { error: `invalid selector: ${s}` };
      }
      if (el) {
        const text = (el.innerText || el.textContent || "")
          .replace(/\s+/g, " ")
          .trim();
        return {
          selector: s,
          tag: el.tagName.toLowerCase(),
          text: text.slice(0, 200),
          length: text.length,
          frame: location.href,
        };
      }
    }
    return null;
  }

  async function testOnTab(host, selectors, out) {
    out.className = "result";
    out.textContent = "Testing…";
    if (!selectors.length) return show(out, "No selectors to test.", true);
    const tab = await findTab(host);
    if (!tab)
      return show(
        out,
        `No open tab on ${host}. Open a job page there first.`,
        true,
      );
    let results;
    try {
      results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: probeSelectors,
        args: [selectors],
      });
    } catch (e) {
      return show(out, `Cannot run on that tab: ${e.message}`, true);
    }
    const hits = results.map((r) => r.result).filter(Boolean);
    const err = hits.find((h) => h.error);
    if (err) return show(out, err.error, true);
    const hit = hits.find((h) => h.selector);
    if (!hit)
      return show(
        out,
        `No match for any selector in ${results.length} frame(s) of "${tab.title || tab.url}".`,
        true,
      );
    out.textContent = "";
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent =
      `matched ${hit.selector} → <${hit.tag}>, ${hit.length} chars` +
      (results.length > 1 ? ` (frame: ${hit.frame})` : "");
    out.appendChild(meta);
    out.appendChild(
      document.createTextNode(hit.text + (hit.length > 200 ? "…" : "")),
    );
  }

  function show(out, msg, isErr) {
    out.className = "result" + (isErr ? " err" : "");
    out.textContent = msg;
  }

  // ------------------------------------------------------------------ wiring

  $("#template").addEventListener("input", (e) => {
    overrides.template = e.target.value;
    e.target.classList.toggle(
      "overridden",
      e.target.value !== M.DEFAULTS.template,
    );
    save();
  });
  $("#reset-template").addEventListener("click", () => {
    delete overrides.template;
    save();
    render();
  });
  $("#add-host").addEventListener("click", () => {
    const input = $("#new-host");
    const host = input.value
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0];
    if (!host || !host.includes(".")) return;
    overrides.sites = overrides.sites || {};
    if (overrides.sites[host] === null) delete overrides.sites[host];
    if (!M.DEFAULTS.sites[host] && !overrides.sites[host]) {
      overrides.sites[host] = {
        title: ["h1"],
        company: [],
        location: [],
        description: [],
      };
    }
    input.value = "";
    save();
    render();
  });
  $("#new-host").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("#add-host").click();
  });

  (async () => {
    overrides = await M.loadOverrides();
    render();
  })();
})();
