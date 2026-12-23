# Magpie

A Chrome extension that copies the job description on the current LinkedIn,
Indeed or Seek page to your clipboard, wrapped in a prompt template you can
edit. One click or one keystroke, then paste into whatever you write cover
letters with.

Manifest V3, plain JavaScript, no build step, no dependencies. Loaded unpacked.

## Install

1. Clone or download this repo.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**
   and choose the repo folder (the one containing `manifest.json`).
3. Optionally pin the toolbar icon.

The keyboard shortcut is `Ctrl+Shift+J` (`⌘+Shift+J` on Mac). If another
extension already owns it, Chrome drops the suggestion silently; set it at
`chrome://extensions/shortcuts`.

## Use

Open a job on a supported site, then do any of:

- click the floating **Copy JD** pill at the bottom of the page
- click the toolbar icon (a small popup copies and confirms, showing the job
  title and company it grabbed)
- press the keyboard shortcut
- right-click the page and choose **Copy JD**

Every route flashes a badge on the toolbar icon: green ✓ copied, grey dot
nothing to copy here yet, red ! something went wrong.

If you select text first, the selection is copied instead of the page's job
description. That works on any site, not only the supported ones.

What lands on the clipboard, with the default template:

```
Write me a cover letter for this role. Put the whole letter in a single code block so I can copy it with one click.

Company: Megaport
Title: Frontend Software Engineer
Location: Remote
Source: https://au.indeed.com/viewjob?jk=abc123

---

**The Opportunity**

- Architect software platforms from concept to deployment
- Design scalable system architectures
...
```

Headings and bullet lists from the original posting are kept as lightweight
markdown so the structure survives.

## Supported sites

| Site     | Hosts                         | Scope               |
| -------- | ----------------------------- | ------------------- |
| LinkedIn | `*.linkedin.com`              | `/jobs/` paths only |
| Indeed   | `*.indeed.com` (any country)  | whole site          |
| Seek     | `*.seek.com`, `*.seek.com.au` | whole site          |

Both the search-results split view and the standalone job page work. On
Indeed's split view the source URL is normalised to a stable `viewjob?jk=`
link; on LinkedIn to `/jobs/view/<id>/`; on Seek to `/job/<id>`.

On Seek, the **View job description** dialog works too: the pill appears when
the dialog opens and copies from it in preference to any job open behind it.
The dialog doesn't show a location, so that field comes out as `(unknown)`.

## Settings

Right-click the toolbar icon and choose **Options**, or open it from the popup.

- **Selectors** for title, company, location and description, per site. Each
  field is a list tried top to bottom; the first match wins. When a site changes
  its markup, add the new selector on the first line and keep the old one
  underneath for pages that haven't rolled over yet.
- **Test on this tab** runs a field's selectors against an open tab on that
  site and shows the first 200 characters it would grab.
- **Prompt template** with placeholders `{{company}}`, `{{title}}`,
  `{{location}}`, `{{url}}` and `{{description}}`. Missing values render as
  `(unknown)`.
- **Add site** for a job board that isn't built in. The shortcut, popup and
  context menu work there; the floating button doesn't, since the content
  script is only declared for the built-in hosts.

Only your changes are stored (in `chrome.storage.sync`, so they follow your
Chrome profile). Defaults live in `extract.js`, and every field has a reset.

## How extraction works

One `extract()` function serves every entry point:

1. **JSON-LD `JobPosting`** if the page has one, but only when its title agrees
   with the title in the DOM. On split-view search pages the embedded JSON-LD
   often describes the job you landed on, not the one you clicked, so a
   mismatch falls through.
2. **Configured selectors** for the site.
3. **Current text selection**, if any.

A description under 200 characters is treated as a failure rather than copied.
Failures are never silent: the button, popup and badge all say so, and the
page console carries the reason chain (`[magpie] ...`).

## Files

| File                  | Role                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------- |
| `manifest.json`       | permissions, content script hosts, command, popup, options page                       |
| `extract.js`          | defaults, config merge, JSON-LD and selector readers, markdown formatter, `extract()` |
| `content.js`          | clipboard write, floating button, on-page feedback; exposes `window.__magpie`         |
| `background.js`       | service worker: context menu, shortcut, popup requests, badge                         |
| `popup.html`, `.js`   | toolbar popup                                                                         |
| `options.html`, `.js` | settings page                                                                         |
| `icons/`              | `magpie.svg` source plus 16/32/48/128 PNGs                                            |

## Permissions

`activeTab`, `scripting`, `storage`, `contextMenus`, `clipboardWrite`. Content
scripts are declared only for the supported hosts. `clipboardWrite` is needed
because the keyboard shortcut runs without a page-level user gesture, and
Chrome refuses clipboard writes from content scripts without one.

## Debugging

- Page console: messages prefixed `[magpie]`. Soft cases (no job open, nothing
  selected) log at info level; real failures at warn.
- Service worker console: `chrome://extensions` → Magpie → **service worker**.
- Quick selector check without the options page, from devtools on a job page:

  ```js
  const sel = {
    title: '[data-testid="jobsearch-JobInfoHeader-title"]',
    company: '[data-testid="inlineHeader-companyName"]',
    location: '[data-testid="inlineHeader-companyLocation"]',
    description: "#jobDescriptionText",
  };
  Object.fromEntries(
    Object.entries(sel).map(([k, s]) => [
      k,
      document.querySelector(s)?.innerText.trim().slice(0, 60),
    ]),
  );
  ```

  Swap in the Seek (`[data-automation="..."]`) or LinkedIn
  (`[id^="JobDetails_AboutTheJob_"]`, `.job-details-jobs-unified-top-card__*`)
  selectors from `extract.js` as needed.

- If it reports "no job open" while a job is clearly on screen, the description
  selector for that site has rotted. Find the new one in devtools and add it at
  the top of the list in settings.
