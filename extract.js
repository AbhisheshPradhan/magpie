// extract.js — shared by content.js (content script), background.js (via
// importScripts) and options.js (via <script>). Defines globalThis.Magpie.
//
// Nothing here touches the DOM at load time, so it is safe in a service worker.

(() => {
  if (globalThis.Magpie) return;

  const MIN_DESCRIPTION_CHARS = 200;

  // Selector fields. Each is an array tried in order; first match wins.
  //   title/company/location/description — extraction
  // A site may also set `path`, a pathname prefix it is limited to ("/jobs/").
  const FIELDS = ["title", "company", "location", "description"];

  // Seek's "View job description" dialog comes first: it carries no
  // data-automation hooks and its classes are hashed, so it is matched by id
  // and structure. While it is closed these miss and the job-page selectors
  // apply. Location isn't in the dialog; the :has() guard stops it borrowing
  // the location of a different job open behind the dialog.
  const SEEK_DIALOG = '#jobDescription[role="dialog"]:not([aria-hidden="true"])';
  const SEEK = {
    title: [
      `${SEEK_DIALOG} h2`,
      '[data-automation="job-detail-title"]',
      "h1",
    ],
    company: [
      `${SEEK_DIALOG} h2 + div`,
      '[data-automation="advertiser-name"]',
    ],
    location: [
      `body:not(:has(${SEEK_DIALOG})) [data-automation="job-detail-location"]`,
    ],
    description: [
      `${SEEK_DIALOG} div:has(> p, > ul)`,
      SEEK_DIALOG,
      '[data-automation="jobAdDetails"]',
    ],
  };

  const DEFAULTS = {
    sites: {
      "indeed.com": {
        title: [
          '[data-testid="jobsearch-JobInfoHeader-title"]',
          "h1.jobsearch-JobInfoHeader-title",
          "h1",
        ],
        company: [
          '[data-testid="inlineHeader-companyName"]',
          '[data-company-name="true"]',
        ],
        // "Job details" box: rows carry no testids, so the location row is
        // the one with the map-pin icon (matched by the start of its path).
        location: [
          '[data-testid="structured-job-summary"] > div:has(path[d^="M11.9984 21.4924"])',
          '[data-testid="inlineHeader-companyLocation"]',
          '[data-testid="jobsearch-JobInfoHeader-companyLocation"]',
          '[data-testid="job-location"]',
        ],
        // Same markup on the job page and the home/search split view.
        description: [
          '[data-testid="viewjob-job-content"] .simple-job-description-html',
          '[data-testid="viewjob-job-content"] .react-native-html-content',
          "#jobDescriptionText",
        ],
      },
      // Seek serves both seek.com.au and au.seek.com; same markup.
      "seek.com": SEEK,
      "seek.com.au": SEEK,
      // LinkedIn: only under /jobs/. Logged-in search pane / job view first,
      // logged-out view last.
      "linkedin.com": {
        path: "/jobs/",
        title: [
          ".job-details-jobs-unified-top-card__job-title h1",
          ".job-details-jobs-unified-top-card__job-title",
          ".jobs-unified-top-card__job-title",
          "h1.top-card-layout__title",
          "h1",
        ],
        company: [
          ".job-details-jobs-unified-top-card__company-name",
          ".jobs-unified-top-card__company-name",
          "a.topcard__org-name-link",
          ".topcard__org-name-link",
        ],
        location: [
          ".job-details-jobs-unified-top-card__primary-description-container .tvm__text",
          ".job-details-jobs-unified-top-card__bullet",
          ".jobs-unified-top-card__bullet",
          ".topcard__flavor--bullet",
        ],
        description: [
          '[id^="JobDetails_AboutTheJob_"]', // new markup: id carries the job id
          "#job-details",
          ".jobs-description-content__text",
          ".jobs-description__content",
          ".jobs-box__html-content",
          ".description__text",
        ],
      },
    },
    template:
      "Write me a cover letter for this role. " +
      "Put the whole letter in a single code block so I can copy it with one click.\n\n" +
      "Company: {{company}}\nTitle: {{title}}\nLocation: {{location}}\nSource: {{url}}\n\n" +
      "---\n\n{{description}}",
  };

  // ---------------------------------------------------------------- config

  // Storage holds only overrides: { sites: { host: { field: [...] } | null }, template }.
  // A site set to null in overrides is treated as removed.
  function mergeConfig(overrides) {
    const o = overrides || {};
    const cfg = {
      sites: {},
      template: typeof o.template === "string" ? o.template : DEFAULTS.template,
    };
    const hosts = new Set([
      ...Object.keys(DEFAULTS.sites),
      ...Object.keys(o.sites || {}),
    ]);
    for (const host of hosts) {
      const d = DEFAULTS.sites[host] || {};
      const s = o.sites ? o.sites[host] : undefined;
      if (s === null) continue;
      const site = {};
      for (const f of FIELDS)
        site[f] = s && Array.isArray(s[f]) ? s[f] : d[f] || [];
      site.path = s && typeof s.path === "string" ? s.path : d.path || "/";
      cfg.sites[host] = site;
    }
    return cfg;
  }

  async function loadOverrides() {
    const { overrides } = await chrome.storage.sync.get("overrides");
    return overrides || {};
  }

  async function loadConfig() {
    return mergeConfig(await loadOverrides());
  }

  // Hostname suffix match: au.indeed.com -> "indeed.com". Longest key wins.
  // When a pathname is given, the site's `path` prefix must match too.
  function siteFor(cfg, hostname, pathname) {
    const host = String(hostname || "").toLowerCase();
    return (
      Object.keys(cfg.sites)
        .filter((h) => host === h || host.endsWith("." + h))
        .filter(
          (h) =>
            pathname == null ||
            String(pathname).startsWith(cfg.sites[h].path || "/"),
        )
        .sort((a, b) => b.length - a.length)[0] || null
    );
  }

  // ------------------------------------------------------------- selectors

  function queryFirst(selectors, root) {
    const scope = root || document;
    for (const sel of selectors || []) {
      if (!sel) continue;
      let el = null;
      try {
        el = scope.querySelector(sel);
      } catch (e) {
        console.warn("[magpie] bad selector", sel, e.message);
      }
      if (el) return el;
    }
    return null;
  }

  function textOf(el) {
    if (!el) return "";
    return (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  }

  // ------------------------------------------------------------- formatter

  const BLOCK = new Set([
    "P",
    "DIV",
    "UL",
    "OL",
    "SECTION",
    "ARTICLE",
    "HEADER",
    "FOOTER",
    "MAIN",
    "ASIDE",
    "TABLE",
    "THEAD",
    "TBODY",
    "TR",
    "BLOCKQUOTE",
    "PRE",
    "DL",
    "DT",
    "DD",
    "HR",
    "FIGURE",
    "FIELDSET",
  ]);
  const HEADING = new Set(["H1", "H2", "H3", "H4", "H5", "H6"]);
  const SKIP = new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEMPLATE",
    "SVG",
    "IFRAME",
    "BUTTON",
    "IMG",
    "VIDEO",
    "SELECT",
    "INPUT",
  ]);

  // Walk a node tree and return lightweight markdown. Inline elements never
  // break; blocks get a blank line; li -> "- "; headings -> "**text**".
  function toText(root) {
    const render = (node, depth) => {
      if (node.nodeType === 3) return node.nodeValue.replace(/\s+/g, " ");
      if (node.nodeType !== 1 && node.nodeType !== 11) return "";
      const tag = node.nodeType === 11 ? "" : node.tagName.toUpperCase();
      if (SKIP.has(tag)) return "";
      if (node.nodeType === 1 && node.hasAttribute("data-magpie")) return "";
      const inner = (d) =>
        Array.from(node.childNodes)
          .map((c) => render(c, d))
          .join("");

      if (tag === "BR") return "\n";
      if (tag === "LI")
        return (
          "\n" +
          "  ".repeat(Math.max(depth - 1, 0)) +
          "- " +
          inner(depth).trim()
        );
      if (tag === "UL" || tag === "OL") {
        // Nested lists: the li already starts with a newline, so no padding.
        const pad = depth > 0 ? "" : "\n\n";
        return pad + inner(depth + 1) + pad;
      }
      if (HEADING.has(tag)) {
        const t = inner(depth).replace(/\*\*/g, "").trim();
        return t ? "\n\n**" + t + "**\n\n" : "";
      }
      if (tag === "B" || tag === "STRONG") {
        const t = inner(depth).trim();
        if (!t || t.includes("\n") || t.includes("**")) return inner(depth);
        return " **" + t + "** ";
      }
      if (tag === "TD" || tag === "TH") return " " + inner(depth) + " ";
      if (BLOCK.has(tag)) return "\n\n" + inner(depth) + "\n\n";
      return inner(depth); // span/a/em/i/u/etc: inline, no break
    };
    return cleanText(render(root, 0));
  }

  function cleanText(s) {
    return s
      .split("\n")
      .map((line) => {
        // Keep indentation on nested list items; strip it everywhere else.
        const m = line.match(/^((?:  )*)- (.*)$/);
        const body = (m ? m[2] : line).replace(/[ \t]+/g, " ").trim();
        return m ? m[1] + "- " + body : body;
      })
      .join("\n")
      .replace(/ \*\*\s*:/g, "**:") // "word ** :" -> "word**:"
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // Plain-text description (no tags): keep the author's newlines.
  function htmlToText(html) {
    const str = String(html || "");
    if (!/<[a-z][\s\S]*>/i.test(str)) {
      return cleanText(
        str
          .replace(/\r\n?/g, "\n")
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&nbsp;/g, " "),
      );
    }
    const doc = new DOMParser().parseFromString(str, "text/html");
    return toText(doc.body);
  }

  // --------------------------------------------------------------- JSON-LD

  function flattenLd(data, out) {
    const acc = out || [];
    if (Array.isArray(data)) data.forEach((d) => flattenLd(d, acc));
    else if (data && typeof data === "object") {
      acc.push(data);
      if (data["@graph"]) flattenLd(data["@graph"], acc);
    }
    return acc;
  }

  function isJobPosting(x) {
    const t = x && x["@type"];
    return t === "JobPosting" || (Array.isArray(t) && t.includes("JobPosting"));
  }

  function ldLocation(jp) {
    const locs = [].concat(jp.jobLocation || []);
    const parts = [];
    for (const loc of locs) {
      const a = (loc && loc.address) || loc || {};
      const country =
        typeof a.addressCountry === "object"
          ? a.addressCountry && a.addressCountry.name
          : a.addressCountry;
      const s = [a.addressLocality, a.addressRegion, country]
        .filter(Boolean)
        .join(", ");
      if (s && !parts.includes(s)) parts.push(s);
    }
    const remote =
      String(jp.jobLocationType || "").toUpperCase() === "TELECOMMUTE";
    if (remote) parts.push("Remote");
    return parts.join(" · ");
  }

  function fromJsonLd(doc) {
    const d = doc || document;
    for (const s of d.querySelectorAll('script[type="application/ld+json"]')) {
      let data;
      try {
        data = JSON.parse(s.textContent);
      } catch (e) {
        continue;
      }
      const jp = flattenLd(data).find(isJobPosting);
      if (!jp) continue;
      const org = jp.hiringOrganization;
      return {
        source: "json-ld",
        title: String(jp.title || "").trim(),
        company: String((org && (org.name || org)) || "").trim(),
        location: ldLocation(jp),
        description: htmlToText(jp.description),
      };
    }
    return null;
  }

  // ------------------------------------------------------------ extraction

  const norm = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();

  function titlesMatch(a, b) {
    const x = norm(a),
      y = norm(b);
    return !!x && !!y && (x.includes(y) || y.includes(x));
  }

  function validDescription(r) {
    return !!(
      r &&
      r.description &&
      r.description.length >= MIN_DESCRIPTION_CHARS
    );
  }

  function fromSelectors(site) {
    const node = queryFirst(site.description);
    if (!node) return null;
    return {
      source: "selectors",
      title: textOf(queryFirst(site.title)),
      company: textOf(queryFirst(site.company)),
      location: textOf(queryFirst(site.location)),
      description: toText(node),
    };
  }

  function fromSelection() {
    const sel = window.getSelection && window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const frag = sel.getRangeAt(0).cloneContents();
    return {
      source: "selection",
      title: document.title,
      company: "",
      location: "",
      description: toText(frag),
    };
  }

  // Canonical URL for the "Source:" line. Indeed SERP URLs carry the job in
  // ?vjk=; turn that into a stable viewjob link. Otherwise drop the query.
  function pageUrl() {
    let u;
    try {
      u = new URL(location.href);
    } catch (e) {
      return location.href;
    }
    if (/(^|\.)indeed\.com$/i.test(u.hostname)) {
      const jk = u.searchParams.get("vjk") || u.searchParams.get("jk");
      if (jk) return `${u.origin}/viewjob?jk=${jk}`;
    }
    if (/(^|\.)linkedin\.com$/i.test(u.hostname)) {
      const id = u.searchParams.get("currentJobId");
      if (id) return `${u.origin}/jobs/view/${id}/`;
    }
    // Seek: search results carry the job in ?jobId=; the apply flow lives
    // under /job/<id>/apply. Both become /job/<id>.
    if (/(^|\.)seek\.com(\.au)?$/i.test(u.hostname)) {
      const id =
        u.searchParams.get("jobId") ||
        (u.pathname.match(/^\/job\/(\d+)/) || [])[1];
      if (id) return `${u.origin}/job/${id}`;
    }
    return u.origin + u.pathname;
  }

  // The one extraction function. Throws with a human-readable message on failure.
  function extract(cfg) {
    const host = siteFor(cfg, location.hostname, location.pathname);
    const site = host ? cfg.sites[host] : null;
    const warnings = [];
    const notes = [];

    // Title selector runs every time so selector rot surfaces immediately.
    const domTitle = site ? textOf(queryFirst(site.title)) : "";
    if (site && !domTitle)
      warnings.push(`title selector matched nothing on ${host}`);

    let result = null;

    const ld = fromJsonLd();
    if (ld) {
      if (domTitle && ld.title && !titlesMatch(ld.title, domTitle)) {
        notes.push(
          `JSON-LD title "${ld.title}" ≠ page title "${domTitle}"; ignored`,
        );
      } else if (!validDescription(ld)) {
        notes.push("JSON-LD description missing or too short");
      } else {
        result = ld;
      }
    }

    let noJob = false; // known site, but nothing that looks like an open job
    if (!result && site) {
      const r = fromSelectors(site);
      if (!r) {
        notes.push(`description selector matched nothing on ${host}`);
        noJob = !ld;
      }
      else if (!validDescription(r))
        notes.push(`description under ${MIN_DESCRIPTION_CHARS} chars`);
      else result = r;
    }

    if (!result) {
      const r = fromSelection();
      if (r && validDescription(r)) result = r;
      else if (r) notes.push("selection too short");
      else if (!site)
        notes.push(`no selectors configured for ${location.hostname}`);
    }

    if (!result) {
      // Soft cases get a friendly message; the technical notes ride along.
      let code = "failed";
      let message = notes.join("; ") || "nothing to extract";
      if (noJob && !window.getSelection()?.toString().trim()) {
        code = "no-job";
        message = "No job open here. Click a job listing, then copy.";
      } else if (!site && !fromSelection()) {
        code = "no-site";
        message =
          "Select the job text first, or open a job on Indeed, Seek or LinkedIn.";
      }
      const err = new Error(message);
      err.code = code;
      err.notes = notes;
      err.site = host;
      throw err;
    }

    return Object.assign(result, { url: pageUrl(), host, warnings, notes });
  }

  function render(template, data) {
    const v = (k) => {
      const s = String(data[k] == null ? "" : data[k]).trim();
      return s || "(unknown)";
    };
    return String(template).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => v(k));
  }

  globalThis.Magpie = {
    DEFAULTS,
    FIELDS,
    MIN_DESCRIPTION_CHARS,
    mergeConfig,
    loadOverrides,
    loadConfig,
    siteFor,
    queryFirst,
    textOf,
    toText,
    htmlToText,
    fromJsonLd,
    fromSelectors,
    fromSelection,
    titlesMatch,
    extract,
    render,
    pageUrl,
  };
})();
