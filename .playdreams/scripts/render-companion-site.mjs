import "./lib/script-run.mjs";
// Build the Companion site (index + pages) into .playdreams/var/companion/index.html.
// Usage: node render-companion-site.mjs [companion-dir] [--notify] [--from-worktree DIR]
// (flag details at the CLI entry at the bottom of this file).
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readArchive } from "./companion-archive.mjs";
import {
  assetUrl,
  feedback,
  fmtStamp,
  fold,
  genPrompt,
  genStamp,
  headline,
  icon,
  inContext,
  mdToHtml,
  renderBlocks,
  rvButton,
  sendButton,
  splitHeadline,
} from "./companion-blocks.mjs";
import { coreAndDesignDocs, projectRootOf } from "./companion-core-docs.mjs";
import { pendingCount, renderFeedbackBody } from "./companion-feedback.mjs";
import { buildGalleryItems, renderGalleryBody } from "./companion-gallery.mjs";
import { deriveLifecycle, lifecycleDaysFromEnv } from "./companion-lifecycle.mjs";
import { listPages, safeSlug } from "./companion-page.mjs";
import { publicUrl } from "./companion-registry.mjs";
import {
  deriveStatus,
  listSessions,
  renderSessionBody,
  validateSession,
} from "./companion-sessions.mjs";
import {
  COMPANION_DIR,
  readAgentEvents,
  readRepliesRaw,
  readRounds,
  resolveFeedback,
} from "./decision-companion.mjs";
import { COMPANION_INDEX } from "./paths.mjs";
import { esc } from "./render-options-html.mjs";
import { renderTopNav } from "./studio-nav.mjs";

const DEFAULT_BUILD_URL = "/.export/web/index.html";

// Resolve the "Latest Build" link from the environment + a build-exists probe.
// An explicit COMPANION_BUILD_URL (the "or whatever needed" escape hatch — e.g. a
// separate dev server) is always treated as live; otherwise the link is enabled
// only when the web export actually exists. The default is a ROOT-ABSOLUTE path so
// it resolves at any page depth (and through the Cloudflare tunnel) — the companion
// server serves the project root with the COOP/COEP headers Godot web needs.
export function buildLinkInfo({ env = {}, exists = false } = {}) {
  const override = env.COMPANION_BUILD_URL;
  return { url: override || DEFAULT_BUILD_URL, exists: override ? true : !!exists };
}

function buildInfoOf(opts = {}) {
  return { url: opts.buildUrl || DEFAULT_BUILD_URL, exists: !!opts.buildExists };
}

// True when the project's web export (`<root>/.export/web/index.html`) exists. The
// project root is the companion dir with its known COMPANION_DIR suffix stripped
// (robust to the dir's depth; tests use a 2-deep docs/companion and just get false).
function exportIndexExists(dir) {
  const root = projectRootOf(dir);
  return root ? existsSync(join(root, ".export", "web", "index.html")) : false;
}

// The home-page Latest Build button (centered, above Recent Pages). Muted when no
// build is available so the user knows to export first.
function buildButton(opts = {}) {
  const info = buildInfoOf(opts);
  return info.exists
    ? `<div class="home-build"><a class="build-link" href="${esc(info.url)}" target="_blank" rel="noopener">${icon("play")} Latest Build</a></div>`
    : `<div class="home-build"><span class="build-link disabled">Latest Build — no build yet</span></div>`;
}

// The Latest Build link in the Home browser's Workspace row.
function buildNavItem(opts = {}) {
  const info = buildInfoOf(opts);
  return info.exists
    ? `<a class="nav-item build-nav" href="${esc(info.url)}" target="_blank" rel="noopener"><span class="t">Latest Build</span></a>`
    : `<span class="nav-item build-nav disabled"><span class="t">Latest Build</span></span>`;
}

// The fixed "Your feedback" Workspace item (NOT an authored entry) — links to the
// aggregated pending-feedback page, with a count badge when anything is pending.
function feedbackNavItem(activeId, opts = {}) {
  const n = Number(opts.feedbackCount ?? 0);
  const cls = `nav-item feedback-nav${activeId === "your-feedback" ? " active" : ""}`;
  const badge = n > 0 ? `<span class="nav-count">${esc(n)}</span>` : "";
  return `<a class="${cls}" href="your-feedback.html"><span class="t">Your feedback</span>${badge}</a>`;
}

// The fixed "Gallery" Workspace item (NOT an authored entry) — links to the
// newest-first art browser, with a count badge of how many images it holds.
function galleryNavItem(activeId, opts = {}) {
  const n = Number(opts.galleryCount ?? 0);
  const cls = `nav-item gallery-nav${activeId === "gallery" ? " active" : ""}`;
  const badge = n > 0 ? `<span class="nav-count">${esc(n)}</span>` : "";
  return `<a class="${cls}" href="gallery.html"><span class="t">Image board</span>${badge}</a>`;
}

// Per-entry management bar. Active entries offer Archive; archived entries offer
// Unarchive + Delete (the two-step safety gate — Delete only after Archive). `kind`
// is carried in data-* so the client posts {id, kind} without inferring kind.
function entryActions(id, kind, archived) {
  if (!id) return "";
  const k = kind || "page";
  if (archived) {
    return `<div class="entry-actions archived" data-id="${esc(id)}" data-kind="${esc(k)}"><span class="ea-state">Archived</span><button class="ea-btn ea-unarchive" type="button">Unarchive</button><button class="ea-btn ea-delete" type="button">Delete</button></div>`;
  }
  return `<div class="entry-actions" data-id="${esc(id)}" data-kind="${esc(k)}"><button class="ea-btn ea-archive" type="button">Archive</button></div>`;
}

// A compact Recent-Pages quick-access card (title + author·time, links to detail).
function recentCard(e) {
  const when = e.updatedAt ? fmtStamp(e.updatedAt) : esc(e.date);
  return `<a class="recent-card" href="${esc(e.href)}" title="${esc(e.title)}"><span class="rc-title">${esc(headline(e.title))}</span><span class="rc-meta">${esc(e.author)} · ${when}</span></a>`;
}

// The unified COMPANION SITE builder. The Companion is a visual, bi-directional
// human<->AI communication surface: AI agents (Jen=art, Civi=design) publish
// authored block-pages AND decision rounds into docs/companion/; this builds a
// static site (one owned stylesheet) the human browses and responds THROUGH
// (the review controls POST to the local server -> replies.events). History is
// preserved: every page + round is kept and listed newest-first.
//
// Pure renderers (renderIndex/renderPage/renderRoundPage) are unit-tested;
// buildSite is the IO that reads sources, renders everything, and copies assets.

const CHOSEN = new Set(["keep", "pick"]);
// Recency key for an entry: the precise update time when known (page write stamp,
// round's latest event, session mtime), else the day `date`. Used for newest-first
// ordering everywhere (feed, sidebar, Recent) so same-day items order by real time.
const entryTime = (e) => e.updatedAt || e.date || "";
const HERE = dirname(fileURLToPath(import.meta.url));
const ASSET_SRC = join(HERE, "companion-assets");

function shell(bodyClass, inner, title) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${esc(title)}</title><link rel="stylesheet" href="assets/companion.css"/></head>
<body class="${bodyClass}">
${inner}
<script src="assets/companion.js"></script>
</body></html>`;
}

function badge(status) {
  const alias = { "awaiting-review": "review", "agent-working": "changes", done: "approved" };
  const s0 = alias[status] ?? status;
  const s = ["approved", "review", "changes"].includes(s0) ? s0 : "review";
  return `<span class="badge b-${s}">${esc(status === "agent-working" ? "agent working" : s)}</span>`;
}

// Review-inbox sections: the index's first question is "what needs me NOW?"
const SECTION_OF = {
  "awaiting-review": "attention",
  review: "attention",
  changes: "attention",
  "agent-working": "working",
  done: "done",
  approved: "done",
  info: "done",
};
const SECTION_TITLES = {
  attention: "Needs your attention",
  working: "Agent working",
  done: "Done",
};

// --- decision rounds ---------------------------------------------------------
function roundModel(events) {
  const sup = {}; // oldId -> newId
  for (const ev of events) if (ev.supersedes) sup[ev.supersedes] = ev.optionId;
  const latest = new Map();
  for (const ev of events) latest.set(ev.optionId, ev); // last wins
  return { sup, options: [...latest.values()] };
}

// Color a verdict pill by convention: reject/cut -> red, modify/defer -> amber, else neutral.
function pillClass(verdict) {
  const s = (verdict || "").trim().toLowerCase();
  if (/(reject|cut|kill|drop)/.test(s)) return "pill bad";
  if (/(modify|change|defer|hold|revise)/.test(s)) return "pill old";
  return "pill";
}

function roundCard(ev, scope, sup, rel = []) {
  const superseded = ev.optionId in sup;
  const chosen = CHOSEN.has((ev.verdict || "").trim());
  const cls = `card${chosen ? " chosen" : ""}${superseded ? " superseded" : ""}`;
  // payloadKind "card": a TEXT option (Civi's design rounds) — the option body
  // is markdown carried in `comment`; payloadRef may be empty. Everything else
  // non-image keeps the raw-ref rendering.
  const media =
    ev.payloadKind === "image"
      ? `<img src="${assetUrl(ev.payloadRef)}" alt="${esc(ev.optionId)}" loading="lazy"/>`
      : ev.payloadKind === "card"
        ? `<div class="card-body">${mdToHtml(ev.comment ?? "")}</div>`
        : `<pre class="ref">${esc(ev.payloadRef)}</pre>`;
  const pill = chosen
    ? `<span class="pill ok">chosen</span>`
    : superseded
      ? `<span class="pill old">→ ${esc(sup[ev.optionId])}</span>`
      : ev.verdict
        ? `<span class="${pillClass(ev.verdict)}">${esc(ev.verdict)}</span>`
        : "";
  const review = superseded
    ? ""
    : `<div class="review" data-scope="${esc(scope)}" data-ref="${esc(ev.optionId)}">
  ${rvButton("approve", "approve")}
  ${rvButton("changes", "request changes")}
  <textarea class="cm" rows="2" placeholder="comment…"></textarea>
  ${sendButton()}</div>`;
  // `context` = the target screen with this asset placed; `prompt` = its generation
  // prompt; both fold if long. The human's replies render under the asset (feedback).
  const ctx = ev.payloadKind === "image" ? inContext(ev.context, ev.contextLabel) : "";
  const cm =
    ev.comment && ev.payloadKind !== "card" ? `<div class="summary">${fold(ev.comment)}</div>` : "";
  return `<figure class="${cls}">${media}${ctx}<figcaption><b>${esc(ev.optionId)}</b>${pill}${genStamp(ev.generatedAt ?? ev.ts)}</figcaption>${cm}${genPrompt(ev.prompt)}${review}${feedback(ev.optionId, rel)}</figure>`;
}

// Pure: one round's events -> a full detail page. `replies` (human write-backs)
// render under each option so past feedback is visible on the round.
export function renderRoundPage(roundNo, events, entries = [], replies = [], _opts = {}) {
  const scope = `round:${roundNo}`;
  const rel = (replies ?? []).filter((r) => r.scope === scope);
  const agent = events[0]?.agent ?? "";
  const date = (events[0]?.ts ?? "").slice(0, 10);
  const { sup, options } = roundModel(events);
  const cards = options.map((ev) => roundCard(ev, scope, sup, rel)).join("\n");
  const id = `round-${roundNo}`;
  const actions = entryActions(id, "round", !!entries.find((e) => e.id === id)?.archived);
  const latest = events.reduce((m, e) => (e.ts && e.ts > m ? e.ts : m), "");
  const when = latest ? fmtStamp(latest) : esc(date);
  const content = `<header class="page-head"><h1>Round ${esc(roundNo)}</h1><span class="meta">${esc(agent)} · ${when} · ${options.length} option(s)</span>${actions}</header>
<main class="stage"><div class="round-grid">${cards}</div></main>`;
  const inner = appShell(renderTopbar(`Round ${roundNo}`), content);
  return shell("round", inner, `Round ${roundNo} — Companion`);
}

// --- authored pages ----------------------------------------------------------
// Pure: a page doc -> a full detail page.
export function renderPage(page, entries = [], _opts = {}) {
  // Slide-style title: a short glanceable <h1>; any descriptive overflow drops into
  // a full-contrast lead paragraph (never a paragraph-length heading).
  const { head, rest } = splitHeadline(page.title);
  const lead = rest ? `<p class="lead">${esc(rest)}</p>` : "";
  const summary = page.summary ? `<p class="summary">${esc(page.summary)}</p>` : "";
  // Generated reference pages (AGENT CORE / Game Design) are read-only — no archive/delete controls.
  const actions = page.readonly
    ? ""
    : entryActions(page.slug, "page", !!entries.find((e) => e.id === page.slug)?.archived);
  const when = page.updatedAt ? fmtStamp(page.updatedAt) : esc(page.date);
  const content = `<header class="page-head"><h1>${esc(head)}</h1><span class="meta">${esc(page.author)} · ${when}</span> ${badge(page.status)}${actions}
${lead}${summary}</header>
<main class="stage">${renderBlocks(page.blocks, `page:${page.slug}`)}</main>`;
  const inner = appShell(renderTopbar(page.title), content);
  return shell("page", inner, `${page.title} — Companion`);
}

// --- index -------------------------------------------------------------------
function imageRefsOfPage(page) {
  const refs = [];
  for (const b of page.blocks ?? []) {
    if (b.img) refs.push(b.img);
    if (b.a) refs.push(b.a);
    for (const it of b.items ?? []) if (it.img) refs.push(it.img);
  }
  return refs.slice(0, 4);
}

function pageToEntry(page) {
  return {
    kind: "page",
    id: page.slug,
    scope: `page:${page.slug}`,
    title: page.title,
    author: page.author || "jen",
    date: page.date || "",
    updatedAt: page.updatedAt || page.date || "",
    status: page.status || "review",
    href: `${page.slug}.html`,
    summary: page.summary || "",
    thumbs: imageRefsOfPage(page),
    group: page.group || "", // entries sharing a group fold together in the sidebar
  };
}

function roundToEntry(roundNo, events) {
  const { sup, options } = roundModel(events);
  const live = options.filter((e) => !(e.optionId in sup));
  const chosen = options.some((e) => CHOSEN.has((e.verdict || "").trim()));
  const updatedAt = events.reduce((m, e) => (e.ts && e.ts > m ? e.ts : m), "");
  return {
    kind: "round",
    id: `round-${roundNo}`,
    scope: `round:${roundNo}`,
    title: `Round ${roundNo}`,
    author: events[0]?.agent || "",
    date: (events[0]?.ts || "").slice(0, 10),
    updatedAt,
    status: chosen ? "approved" : "review",
    href: `round-${roundNo}.html`,
    summary: `${live.length} option(s)`,
    thumbs: options
      .filter((e) => e.payloadKind === "image")
      .map((e) => e.payloadRef)
      .slice(0, 4),
    // rounds of the same stage/process/asset share a `group` and fold together
    // in the sidebar (set on the round's events).
    group: events.find((e) => e.group)?.group || "",
  };
}

function entryCard(e) {
  const thumbs = e.thumbs.length
    ? `<div class="entry-thumbs">${e.thumbs.map((t) => `<img src="${assetUrl(t)}" alt="" loading="lazy"/>`).join("")}</div>`
    : "";
  const search = `${e.title} ${e.author} ${e.summary}`.toLowerCase();
  return `<article class="entry" data-author="${esc(e.author)}" data-ts="${esc(e.date)}" data-search="${esc(search)}">
  <div class="entry-head"><h2><a href="${esc(e.href)}" title="${esc(e.title)}">${esc(headline(e.title))}</a></h2><span class="meta">${esc(e.author)} · ${esc(e.date)}</span>${badge(e.status)}${entryActions(e.id, e.kind, false)}</div>
  ${e.summary ? `<p class="summary">${esc(e.summary)}</p>` : ""}${thumbs}</article>`;
}

// --- the shared app shell: one header line on EVERY page, no sidebar --------
// Stable id for a Home-browser fold group, so client-side fold-state (companion.js) survives
// across pages — a slug of the LABEL (author/group name), never an array index.
function foldSlug(s) {
  return (
    String(s)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "x"
  );
}
function avatar(name, who) {
  const initial = esc((name || "?").slice(0, 1).toUpperCase());
  const base = (name || "x").charCodeAt(0) || 120;
  const bg = who === "you" ? "#8A867C" : `hsl(${(base * 11) % 360} 34% 50%)`;
  return `<span class="nav-av" style="background:${bg}">${initial}</span>`;
}
function sideItem(e, activeId) {
  // AGENT CORE files (Jen ethos/art-direction, Civi pillars/design-log) get a special-coloured
  // "AGENT CORE" tag; Game-Design docs are reference (no status badge); everything else keeps its badge.
  const cls = `nav-item${e.id === activeId ? " active" : ""}${e.core ? " core" : ""}${e.hub ? " hub" : ""}`;
  const tag = e.core
    ? `<span class="badge b-core">${esc(e.coreLabel ?? "AGENT CORE")}</span>`
    : e.kind === "design"
      ? ""
      : badge(e.status);
  return `<a class="${cls}" href="${esc(e.href)}" title="${esc(e.title)}" data-search="${esc(`${e.title} ${e.author}`.toLowerCase())}"><span class="t">${esc(headline(e.title))}</span>${tag}</a>`;
}
// Render one list of entries as browser nodes: standalone items first, then any
// `group` (iterations on the same art/screen) folded under a nested counted folder.
// Reused for an author's ACTIVE entries AND, recursively, for its ARCHIVED ones —
// so archived entries keep the same internal group hierarchy.
function renderEntryList(list, activeId, foldPrefix = "") {
  const groups = {};
  const standalone = [];
  for (const e of list) {
    if (e.group) {
      if (!groups[e.group]) groups[e.group] = [];
      groups[e.group].push(e);
    } else standalone.push(e);
  }
  // Pin AGENT CORE files + the Game-Design hub to the TOP of their section (stable: the rest keep
  // their newest-first order).
  standalone.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
  const folders = Object.keys(groups)
    .sort()
    .map((g) => {
      const open = groups[g].some((e) => e.id === activeId) ? " open" : "";
      const foldId = `${foldPrefix}group-${foldSlug(g)}`;
      return `<details class="nav-folder sub" data-fold-id="${esc(foldId)}"${open}><summary><span class="t">${esc(g)}</span><span class="nav-count">${groups[g].length}</span></summary>${groups[g].map((e) => sideItem(e, activeId)).join("\n")}</details>`;
    })
    .join("\n");
  return `${standalone.map((e) => sideItem(e, activeId)).join("\n")}${folders}`;
}

// The Home page's entries browser (there is NO left sidebar on any page — navigation is the one
// header row): a filter, the Workspace links (Your feedback, the static Gallery, Latest Build),
// then every entry grouped by author. Each author's archived entries collapse into a nested
// "Archived" folder (only when present), preserving the same group hierarchy inside it.
function renderBrowse(entries = [], activeId = "", opts = {}) {
  // Newest-first: a new page/round/session appears at the TOP of its author's list.
  // `navHidden` entries (e.g. individual feature docs) still get pages built, but
  // are reached via their index entry ("Features Docs") — never dumped into the nav.
  const sorted = [...entries]
    .filter((e) => !e.navHidden)
    .sort((a, b) => String(entryTime(b)).localeCompare(String(entryTime(a))));
  const byAuthor = {};
  for (const e of sorted) {
    const author = e.author || "—";
    if (!byAuthor[author]) byAuthor[author] = [];
    byAuthor[author].push(e);
  }
  const authors = Object.keys(byAuthor)
    .sort()
    .map((a) => {
      const list = byAuthor[a];
      const active = list.filter((e) => !e.archived);
      const archived = list.filter((e) => e.archived);
      const authorId = `author-${foldSlug(a)}`;
      const archivedFolder = archived.length
        ? `<details class="nav-folder archived" data-fold-id="${authorId}-archived"${archived.some((e) => e.id === activeId) ? " open" : ""}><summary><span class="t">Archived</span><span class="nav-count">${archived.length}</span></summary>${renderEntryList(archived, activeId, `${authorId}-archived-`)}</details>`
        : "";
      return `<details class="nav-folder" data-fold-id="${authorId}" open><summary>${avatar(a)}<span class="t">${esc(a)}</span></summary>${renderEntryList(active, activeId, `${authorId}-`)}${archivedFolder}</details>`;
    })
    .join("\n");
  return `<section class="browse" aria-label="Browse entries">
<input class="filter" type="text" placeholder="filter…" aria-label="filter"/>
<div class="nav-label">Workspace</div>
<div class="browse-ws">${feedbackNavItem(activeId, opts)}${galleryNavItem(activeId, opts)}${buildNavItem(opts)}</div>
<div class="nav-label">Entries</div>
<div class="browse-tree">${authors || '<p class="meta">No entries yet.</p>'}</div>
</section>`;
}
// ONE header line on every page: brand, the studio nav (studio-nav.mjs, shared with the Art
// Studio shells, plus this site's own Home: its index.html), the page as a slim crumb, the theme toggle.
function renderTopbar(crumb = "", active = "") {
  return `<div class="brand"><span class="brand-mark">PD</span><span class="brand-text"><span class="brand-name">PlayDreams</span><span class="brand-sub">Studio</span></span></div>
${renderTopNav(active, { hrefs: { home: "index.html" }, withHome: true })}
${crumb ? `<div class="crumbs"><span class="sep">/</span><b>${esc(crumb)}</b></div>` : ""}
<div class="topbar-spacer"></div>
<div class="theme-toggle"><button class="tt-opt tt-light on" type="button" data-theme="light" aria-label="light">${icon("sun")}</button><button class="tt-opt tt-dark" type="button" data-theme="dark" aria-label="dark">${icon("moon")}</button></div>`;
}
function appShell(topbar, content) {
  return `<div class="app"><div class="main"><header class="topbar">${topbar}</header><div class="content">${content}</div></div></div>`;
}

// Pure: entries (mixed pages + rounds) -> the index HTML, newest-first.
export function renderIndex(entries, opts = {}) {
  const title = opts.title ?? "Companion";
  const sorted = [...entries].sort((a, b) =>
    String(entryTime(b)).localeCompare(String(entryTime(a))),
  );
  // Archived entries leave the active surfaces — feed AND Recent — but stay in the Home browser.
  // Generated reference (AGENT CORE / Game Design) is pinned in the browser + its own home section,
  // never the inbox.
  const active = sorted.filter((e) => !e.archived && e.kind !== "core" && e.kind !== "design");
  // Lifecycle declutter (Phase 1): sort active entries onto feed / reference / closed at
  // render time (no state writes). `{now, windowDays}` thread in as one params object —
  // the derivation never reads the wall clock (D6).
  const lived = deriveLifecycle(active, {
    now: opts.now,
    windowDays: opts.lifecycleDays ?? lifecycleDaysFromEnv(),
    replies: opts.replies ?? [],
    agentEvents: opts.agentEvents ?? [],
  });
  const bySection = { attention: [], working: [], done: [] };
  for (const e of lived) {
    if (e.shelf !== "feed") continue; // reference + closed leave the open list
    bySection[SECTION_OF[e.status] ?? "attention"].push(e);
  }
  const feed = ["attention", "working", "done"]
    .filter((k) => bySection[k].length)
    .map(
      (k) =>
        `<h2 class="inbox-h">${SECTION_TITLES[k]} (${bySection[k].length})</h2>\n${bySection[k].map(entryCard).join("\n")}`,
    )
    .join("\n");
  // Game Design: the nav-level design docs (GDD + the Features Docs index), always
  // viewable. Individual feature pages are navHidden — reached through the index.
  const design = sorted.filter((e) => e.kind === "design" && !e.hub && !e.navHidden);
  const hub = sorted.find((e) => e.kind === "design" && e.hub);
  const designHtml = design.length
    ? `<section class="gamedesign"><h2 class="recent-h">${hub ? `<a href="${esc(hub.href)}">Game Design</a>` : "Game Design"}</h2><div class="recent-list">${design.map(recentCard).join("")}</div></section>`
    : "";
  const recent = active.slice(0, 5);
  const recentHtml = recent.length
    ? `<section class="recent"><h2 class="recent-h">Recent Pages</h2><div class="recent-list">${recent.map(recentCard).join("")}</div></section>`
    : "";
  const updated = (opts.now ? opts.now() : new Date().toISOString()).slice(0, 16).replace("T", " ");
  // Reference shelf: plain reference/info documents are kept OFF the home page entirely —
  // the strip grew into an unbounded archive index that dominated the page. They stay in the
  // Home browser (and at their own URLs); the `reference` shelf still keeps them out of the inbox.
  // Closed / superseded (rules 2 + 3b): a collapsed fold — reachable, out of the open list.
  // Stamped "derived as of <now>" so a static file:// snapshot is honest about when its
  // expiry math ran (it can't re-derive itself after export).
  const closedEntries = lived.filter((e) => e.shelf === "closed");
  const closedHtml = closedEntries.length
    ? `<details class="closed-fold"><summary>Closed / superseded (${closedEntries.length})</summary><p class="derived-note">derived as of ${esc(updated)}</p>${closedEntries.map(entryCard).join("\n")}</details>`
    : "";
  const content = `<header class="stage-head"><h1 class="stage-title">Home</h1><p class="sub">${sorted.length} entr${sorted.length === 1 ? "y" : "ies"} · updated ${esc(updated)}</p></header>
${buildButton(opts)}
${designHtml}
${recentHtml}
<div class="feed">${feed || '<p class="sub">No decisions or pages yet.</p>'}</div>
${closedHtml}
${renderBrowse(sorted, "index", opts)}`;
  const inner = appShell(renderTopbar("", "home"), content);
  return shell("index", inner, title);
}

// --- build (IO) --------------------------------------------------------------
// Read sources from `dir`, render every page + round, copy assets, write index.
// Returns the index path.
export function buildSite(dir = COMPANION_DIR, opts = {}) {
  mkdirSync(join(dir, "assets"), { recursive: true });
  for (const a of ["companion.css", "companion.js", "companion-reply-queue.mjs"])
    copyFileSync(join(ASSET_SRC, a), join(dir, "assets", a));

  // Two passes: gather ALL entries first so the Home browser lists every page.
  const pages = listPages(dir);
  const rounds = readRounds(join(dir, "decisions.events"));
  // The RESOLVED feedback set (amendments folded, withdrawn roots dropped) is the
  // ONE canonical reply view — threaded into every renderer AND the status
  // derivation below; the raw log is read only to fold it, never rendered.
  const replies = resolveFeedback(readRepliesRaw(join(dir, "replies.events")));
  const agentEvents = readAgentEvents(join(dir, "agent.events"));
  const sessions = listSessions(dir);
  const archiveMap = readArchive(dir);
  const markArchived = (e) => {
    if (archiveMap[e.id]) {
      e.archived = true;
      e.archivedAt = archiveMap[e.id];
    }
    return e;
  };

  const entries = [];
  for (const page of pages) entries.push(markArchived(pageToEntry(page)));
  for (const [n, events] of Object.entries(rounds))
    entries.push(markArchived(roundToEntry(n, events)));
  // Density-guideline warnings are authoring lint, not per-build noise — collect
  // them (deduped) and emit ONE summary line, not one line per session every build
  // (buildSite now reruns on every archive/delete, which would spam otherwise).
  const sessionWarnings = new Set();
  for (const s of sessions) {
    for (const w of validateSession(s)) sessionWarnings.add(w);
    const slug = `session-${safeSlug(s.id)}`;
    entries.push(
      markArchived({
        kind: "session",
        id: slug,
        scope: `session:${s.id}`,
        mode: s.mode,
        title: s.title ?? s.id,
        author: s.agent || "",
        date: s.date || "",
        updatedAt: s.updatedAt || s.date || "",
        status: deriveStatus(s, replies, agentEvents),
        href: `${slug}.html`,
        summary: s.question || "",
        thumbs: (s.options ?? [])
          .map((o) => o.image)
          .filter(Boolean)
          .slice(0, 4),
        group: s.group || "",
      }),
    );
  }
  if (sessionWarnings.size)
    console.warn(
      `[companion] ${sessionWarnings.size} session density warning(s): ${[...sessionWarnings].join("; ")}`,
    );

  // AGENT CORE contract files + Game-Design docs, read from the project (outside the companion dir),
  // surfaced as read-only, always-current pages. Skipped when the dir isn't a real project tree.
  const root = projectRootOf(dir);
  const coreDesign = root ? coreAndDesignDocs(root) : [];
  for (const cd of coreDesign) entries.push(cd.entry);

  // The Gallery browse feed — every image under the configured art roots, newest
  // first, enriched by the Jen ledgers (cost-ledger PASS rows, taste, web-fetch
  // provenance) for timestamps + captions. Empty (and gracefully skipped) when the
  // dir isn't a real project tree.
  const galleryItems = root ? buildGalleryItems(root, { now: opts.now }) : [];

  // Resolve the Latest Build link once and thread it through every page's shell.
  const link = buildLinkInfo({ env: process.env, exists: exportIndexExists(dir) });
  const siteOpts = {
    ...opts,
    buildUrl: link.url,
    buildExists: link.exists,
    feedbackCount: pendingCount(replies),
    galleryCount: galleryItems.length,
    // Lifecycle inputs threaded to renderIndex (Phase 1): the RESOLVED reply set +
    // agent events feed the render-time declutter derivation; the window is resolved
    // once here so `{now, windowDays}` stay a single injected params object (D6).
    replies,
    agentEvents,
    lifecycleDays: lifecycleDaysFromEnv(process.env),
  };

  for (const page of pages)
    writeFileSync(join(dir, `${page.slug}.html`), renderPage(page, entries, siteOpts));
  for (const [n, events] of Object.entries(rounds))
    writeFileSync(
      join(dir, `round-${n}.html`),
      renderRoundPage(n, events, entries, replies, siteOpts),
    );
  for (const s of sessions) {
    const slug = `session-${safeSlug(s.id)}`;
    const actions = entryActions(slug, "session", !!entries.find((e) => e.id === slug)?.archived);
    const inner = appShell(
      renderTopbar(s.title ?? s.id),
      actions + renderSessionBody(s, { replies, agentEvents }),
    );
    writeFileSync(
      join(dir, `${slug}.html`),
      shell(`session mode-${s.mode}`, inner, `${s.title ?? s.id} — Companion`),
    );
  }
  for (const cd of coreDesign)
    writeFileSync(join(dir, cd.entry.href), renderPage(cd.page, entries, siteOpts));

  // The aggregated "Your feedback" page — a fixed Workspace surface (not an
  // authored entry), fed the same resolved reply set as every other renderer.
  const feedbackInner = appShell(
    renderTopbar("Your feedback"),
    renderFeedbackBody(replies, { now: opts.now }),
  );
  writeFileSync(
    join(dir, "your-feedback.html"),
    shell("feedback", feedbackInner, "Your feedback — Companion"),
  );

  // The "Gallery" page — a fixed Workspace surface (not an authored entry): the
  // newest-first art browser, reusing the bGallery renderer (review-free). Always
  // written, with a friendly empty state when there's no art yet.
  const galleryInner = appShell(
    renderTopbar("Image board"),
    renderGalleryBody(galleryItems, { now: opts.now }),
  );
  writeFileSync(join(dir, "gallery.html"), shell("gallery", galleryInner, "Gallery — Companion"));

  const indexPath = join(dir, "index.html");
  writeFileSync(indexPath, renderIndex(entries, siteOpts));
  return indexPath;
}

// --- worktree asset sync (publish-from-a-worktree) ---------------------------
// A page authored in a git WORKTREE refers to assets by PROJECT-RELATIVE path
// ("art/hero.png"). companion-serve serves the MAIN repo's root, so those refs 404
// unless the files also exist there — which used to mean a manual copy step. This
// walks the companion SOURCES (pages, sessions, rounds), finds every asset ref that
// is missing under the served root but present under the worktree, and copies it in.
// Never overwrites: a ref that already resolves under the served root is left alone.
const ASSET_EXT = /\.(png|jpe?g|webp|gif|svg|avif|bmp|mp4|webm|mov|m4v)$/i;

function looksLikeAssetRef(s) {
  if (typeof s !== "string" || !ASSET_EXT.test(s)) return false;
  if (/^(https?:|data:|blob:|\/)/i.test(s)) return false; // remote or root-absolute
  const norm = s.replaceAll("\\", "/").replace(/^\.\//, "");
  if (norm.startsWith("../") || norm.includes("/../")) return false; // never escape the root
  return true;
}

function walkRefs(value, out) {
  if (typeof value === "string") {
    if (looksLikeAssetRef(value)) out.add(value.replaceAll("\\", "/").replace(/^\.\//, ""));
  } else if (Array.isArray(value)) {
    for (const v of value) walkRefs(v, out);
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) walkRefs(v, out);
  }
}

// Every project-relative asset ref any companion source mentions, deduped + sorted.
// Shape-agnostic on purpose (walks values, not a key whitelist) so a new block field
// or session key can't silently drop out of the sync.
export function collectAssetRefs(dir = COMPANION_DIR) {
  const refs = new Set();
  for (const page of listPages(dir)) walkRefs(page, refs);
  for (const s of listSessions(dir)) walkRefs(s, refs);
  for (const events of Object.values(readRounds(join(dir, "decisions.events"))))
    walkRefs(events, refs);
  return [...refs].sort();
}

// Copy every referenced asset that exists in `from` (the worktree root) but not under
// the served project root. Returns {copied, missing, present} — `missing` is the honest
// list of refs neither tree has (they will still 404; the caller reports them).
export function syncWorktreeAssets({ dir = COMPANION_DIR, from, to } = {}) {
  const root = to ?? projectRootOf(dir);
  if (!from) throw new Error("syncWorktreeAssets: `from` (the worktree root) is required");
  if (!root)
    throw new Error(`syncWorktreeAssets: cannot resolve the served project root from "${dir}"`);
  const copied = [];
  const missing = [];
  const present = [];
  for (const ref of collectAssetRefs(dir)) {
    const dst = join(root, ref);
    if (existsSync(dst)) {
      present.push(ref);
      continue;
    }
    const src = join(from, ref);
    if (!existsSync(src)) {
      missing.push(ref);
      continue;
    }
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    copied.push(ref);
  }
  return { copied, missing, present };
}

// Where the human has to go to see the round: the public URL when the site is
// exposed, else the local index (+ how to serve it).
export function notifyUrl(env = process.env) {
  return (
    publicUrl(env) ?? `${COMPANION_INDEX} (serve: node .playdreams/scripts/companion-serve.mjs)`
  );
}

export function notifyText(env = process.env) {
  return `Companion updated — a new round/page awaits your review: ${notifyUrl(env)}`;
}

// CLI: node render-companion-site.mjs [companion-dir] [--notify] [--from-worktree DIR]
// --notify: after building, ping Telegram (when JEN_TELEGRAM_ENABLED) so the human
// knows a round/page awaits review. Failure never blocks the build, but an unsent
// notify prints an UNMISSABLE stderr banner — a silent skip once left an approval
// round waiting unseen.
// --from-worktree DIR: copy referenced assets that live only in the worktree DIR into
// the served project root first, so a page published from a worktree isn't all broken
// images.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const dirArg =
    process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : COMPANION_DIR;
  const wtIdx = process.argv.indexOf("--from-worktree");
  if (wtIdx >= 0) {
    const from = process.argv[wtIdx + 1];
    if (!from || from.startsWith("--")) {
      console.error("[companion] --from-worktree needs a directory");
      process.exit(1);
    }
    const r = syncWorktreeAssets({ dir: dirArg, from });
    console.log(
      `[companion] worktree assets: ${r.copied.length} copied, ${r.present.length} already served, ${r.missing.length} missing`,
    );
    for (const ref of r.copied) console.log(`[companion]   + ${ref}`);
    if (r.missing.length)
      console.error(
        `[companion] STILL MISSING (will 404): ${r.missing.join(", ")} — not found in ${from} either`,
      );
  }
  console.log(buildSite(dirArg));
  if (process.argv.includes("--notify")) {
    const { formatNotifySkip } = await import("./notify.mjs");
    try {
      const { loadJenConfig } = await import("./jen-config.mjs");
      const cfg = loadJenConfig("."); // also loads .env into process.env
      const { notify } = await import("./notify.mjs");
      const r = await notify({ text: notifyText(process.env) }, cfg);
      if (r.sent) console.log("[companion] telegram notified");
      else console.error(formatNotifySkip({ reason: r.reason, url: notifyUrl(process.env) }));
    } catch (e) {
      console.error(
        formatNotifySkip({ reason: `notify threw: ${e.message}`, url: notifyUrl(process.env) }),
      );
    }
  }
}
