import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { archive } from "./companion-archive.mjs";
import { writePage } from "./companion-page.mjs";
import { appendEvent, appendReply, resolveFeedback } from "./decision-companion.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { COMPANION_DIR } from "./paths.mjs";
import {
  buildLinkInfo,
  buildSite,
  collectAssetRefs,
  notifyText,
  notifyUrl,
  renderIndex,
  renderPage,
  renderRoundPage,
  syncWorktreeAssets,
} from "./render-companion-site.mjs";

const entries = [
  {
    kind: "page",
    id: "art-mood",
    title: "Mood v2",
    author: "jen",
    date: "2026-06-03",
    status: "approved",
    href: "art-mood.html",
    summary: "warmer",
    thumbs: ["art/v2.png"],
  },
  {
    kind: "round",
    id: "round-5",
    title: "Round 5",
    author: "civi",
    date: "2026-06-05",
    status: "review",
    href: "round-5.html",
    summary: "3 option(s)",
    thumbs: ["art/a.png"],
  },
];

test("renderIndex: app shell + PD brand + entries browser by author + newest-first feed", () => {
  const html = renderIndex(entries, { now: () => "2026-06-06T00:00:00Z" });
  assert.ok(
    html.indexOf("Round 5") < html.indexOf("Mood v2"),
    "newest entry (2026-06-05 round) first in feed",
  );
  assert.match(html, /class="app"/, "wrapped in the persistent app shell");
  assert.match(html, /class="brand-mark">PD</, "PD brand mark");
  assert.match(
    html,
    /<header class="topbar">[\s\S]*?<a id="nav-home" class="nav-item active" href="index\.html" aria-current="page"><span class="t">Home/,
    "Home is the active header nav item on the index",
  );
  assert.match(
    html,
    /<details class="nav-folder" data-fold-id="author-civi" open><summary>[\s\S]*?>civi<\/span>/,
  );
  assert.match(html, />jen<\/span>/);
  assert.match(html, /badge b-approved/);
  assert.match(html, /2 entries/);
  assert.match(html, /data-ts="2026-06-05"/);
});

test("the Home browser folds grouped entries (iterations); every page has the one-line header and no sidebar", () => {
  const es = [
    {
      id: "ember-v1",
      title: "Ember v1",
      author: "jen",
      date: "2026-06-01",
      status: "approved",
      href: "ember-v1.html",
      group: "Ember color",
      thumbs: [],
    },
    {
      id: "ember-v2",
      title: "Ember v2",
      author: "jen",
      date: "2026-06-02",
      status: "review",
      href: "ember-v2.html",
      group: "Ember color",
      thumbs: [],
    },
    {
      id: "solo",
      title: "Solo note",
      author: "civi",
      date: "2026-06-03",
      status: "review",
      href: "solo.html",
      thumbs: [],
    },
  ];
  const html = renderPage(
    {
      slug: "ember-v2",
      title: "Ember v2",
      author: "jen",
      date: "2026-06-02",
      status: "review",
      blocks: [],
    },
    es,
  );
  assert.match(html, /class="app"/, "detail pages get the shell too");
  assert.doesNotMatch(
    html,
    /class="sidebar"|<aside|sidebar-foot/,
    "no left sidebar on a detail page",
  );
  assert.doesNotMatch(html, /class="icon-btn menu"/, "no sidebar toggle or nav menu button");
  assert.match(
    html,
    /<header class="topbar">[\s\S]*?<nav class="top-nav"/,
    "the nav is in the header",
  );
  assert.match(html, /<b>Ember v2<\/b>/, "the page is the header's crumb");
  assert.match(html, /class="theme-toggle"/, "topbar has the light/dark toggle");
  const idx = renderIndex(es, { now: () => "2026-06-06T00:00:00Z" });
  assert.match(
    idx,
    /<details class="nav-folder sub" data-fold-id="author-jen-group-ember-color"><summary><span class="t">Ember color<\/span><span class="nav-count">2<\/span>/,
    "iterations fold under a counted folder in the Home browser, with a stable fold id",
  );
});

test("sidebar fold ids are stable slugs of the label, not array indexes (survive reordering)", () => {
  const a = [
    {
      kind: "page",
      id: "p1",
      title: "P1",
      author: "jen",
      date: "2026-06-01",
      status: "review",
      href: "p1.html",
      thumbs: [],
    },
    {
      kind: "round",
      id: "round-1",
      title: "Round 1",
      author: "civi",
      date: "2026-06-02",
      status: "review",
      href: "round-1.html",
      thumbs: [],
    },
  ];
  const b = [...a].reverse();
  const htmlA = renderIndex(a);
  const htmlB = renderIndex(b);
  assert.ok(htmlA.includes('data-fold-id="author-civi"'));
  assert.ok(htmlA.includes('data-fold-id="author-jen"'));
  // Same author set, different array order -> identical fold ids (no positional id).
  assert.ok(htmlB.includes('data-fold-id="author-civi"'));
  assert.ok(htmlB.includes('data-fold-id="author-jen"'));
});

test("buildSite copies a companion.js that restores + persists sidebar fold state via localStorage", () => {
  const root = makeTempDir("companion-foldjs-");
  const dir = join(root, "docs", "companion");
  try {
    buildSite(dir, { now: () => "2026-06-06T00:00:00Z" });
    const js = readFileSync(join(dir, "assets", "companion.js"), "utf8");
    assert.match(js, /data-fold-id/, "reads the server-rendered fold ids");
    assert.match(js, /localStorage/, "persists fold state client-side");
    assert.match(js, /addEventListener\("toggle"/, "writes back on every <details> toggle");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("renderIndex escapes untrusted titles/summaries (no injection) and handles empty", () => {
  const evil = [
    {
      kind: "page",
      id: "x",
      title: "<script>x</script>",
      author: "jen",
      date: "2026-01-01",
      status: "review",
      href: "x.html",
      summary: '"><img onerror=1>',
      thumbs: [],
    },
  ];
  const html = renderIndex(evil);
  assert.ok(!/<script>x<\/script>/.test(html));
  assert.ok(!/<img onerror=1>/.test(html));
  assert.match(renderIndex([]), /No decisions or pages yet/);
});

test("renderPage renders blocks against the owned stylesheet with a review scope", () => {
  const html = renderPage({
    slug: "art-mood",
    title: "Mood v2",
    author: "jen",
    date: "2026-06-03",
    status: "approved",
    summary: "warmer",
    blocks: [
      { type: "art-version", img: "art/v2.png", ref: "art/v2.png", version: 2, current: true },
    ],
  });
  assert.match(html, /<body class="page">/);
  assert.match(html, /href="assets\/companion\.css"/);
  assert.match(html, /src="assets\/companion\.js"/);
  assert.match(html, /data-scope="page:art-mood"/);
  assert.match(html, /class="cur">current/);
});

test("renderRoundPage rings the chosen option, fades + arrows the superseded, and offers review on live options", () => {
  const events = [
    {
      agent: "jen",
      round: 2,
      optionId: "c",
      payloadKind: "image",
      payloadRef: "art/c.png",
      verdict: "modify",
    },
    {
      agent: "jen",
      round: 2,
      optionId: "c2",
      payloadKind: "image",
      payloadRef: "art/c2.png",
      verdict: "keep",
      supersedes: "c",
    },
  ];
  const html = renderRoundPage("2", events);
  assert.match(html, /card chosen/);
  assert.match(html, /card superseded/);
  assert.match(html, /→ c2/);
  // a rejected option's verdict pill is colored red by convention
  const rej = renderRoundPage("3", [
    {
      agent: "jen",
      round: 3,
      optionId: "X",
      payloadKind: "image",
      payloadRef: "art/x.png",
      verdict: "reject",
    },
  ]);
  assert.match(rej, /class="pill bad">reject/);
  assert.match(html, /data-scope="round:2" data-ref="c2"/, "live option is reviewable");
  assert.ok(
    !/data-ref="c"[^2]/.test(html.replace(/→ c2/g, "")),
    "superseded option has no review control",
  );
});

test('roundCard reply control uses a multi-line <textarea class="cm"> (roundCard)', () => {
  const html = renderRoundPage("2", [
    { agent: "jen", round: 2, optionId: "a", payloadKind: "image", payloadRef: "art/a.png" },
  ]);
  assert.match(html, /<textarea class="cm"/, "roundCard renders a multi-line textarea");
  assert.doesNotMatch(html, /<input class="cm"/, "roundCard no longer uses a single-line input");
});

test("renderRoundPage honors the resolved reply set (withdrawn gone, amendment shows final)", () => {
  const events = [
    { agent: "jen", round: 7, optionId: "a", payloadKind: "image", payloadRef: "art/a.png" },
  ];
  const raw = [
    { ts: "1", id: "r1", scope: "round:7", ref: "a", verdict: "changes", comment: "too sharp" },
    {
      ts: "2",
      id: "r2",
      scope: "round:7",
      ref: "a",
      amends: "r1",
      verdict: "changes",
      comment: "soften the edges",
    },
  ];
  const html = renderRoundPage("7", events, [], resolveFeedback(raw));
  assert.match(html, /soften the edges/, "the amendment's final content renders");
  assert.doesNotMatch(html, /too sharp/, "the superseded comment does not");
});

test("the Home browser lists entries newest-first (a new page appears at the top, not the bottom)", () => {
  const es = [
    {
      id: "old",
      title: "Old page",
      author: "jen",
      date: "2026-06-01",
      status: "review",
      href: "old.html",
      thumbs: [],
    },
    {
      id: "new",
      title: "New page",
      author: "jen",
      date: "2026-06-09",
      status: "review",
      href: "new.html",
      thumbs: [],
    },
  ];
  // pass entries oldest-first; the browser must still render newest-first
  const idx = renderIndex(es, { now: () => "2026-06-10T00:00:00Z" });
  const html = idx.slice(idx.indexOf('<section class="browse"'));
  assert.ok(
    html.indexOf('href="new.html"') < html.indexOf('href="old.html"'),
    "newer entry is higher in the browser",
  );
});

test("renderRoundPage shows the in-context preview, the generation prompt, and the human's replies under an option", () => {
  const events = [
    {
      agent: "jen",
      round: 7,
      optionId: "a",
      payloadKind: "image",
      payloadRef: "art/tile-a.png",
      context: "art/screen-board.png",
      contextLabel: "Board",
      prompt: "an isometric ruby tile, flat key",
    },
  ];
  const replies = [
    { ts: "1", scope: "round:7", ref: "a", verdict: "changes", comment: "edges too sharp" },
  ];
  const html = renderRoundPage("7", events, [], replies);
  assert.match(html, /class="in-context"/, "in-context screen preview");
  assert.match(html, /class="ctx-img" src="\.\.\/\.\.\/\.\.\/art\/screen-board\.png"/);
  assert.match(html, /class="gen-prompt"/, "generation prompt shown");
  assert.match(html, /isometric ruby tile/);
  assert.match(html, /<ol class="fb">/, "human feedback under the asset");
  assert.match(html, /edges too sharp/);
});

test("buildSite folds rounds sharing a group under one sidebar folder", () => {
  const root = makeTempDir("companion-grp-");
  const dir = join(root, "docs", "companion");
  try {
    const ev = join(dir, "decisions.events");
    appendEvent(
      {
        agent: "jen",
        round: 1,
        optionId: "A",
        payloadKind: "image",
        payloadRef: "art/a.png",
        verdict: "",
        group: "Board tiles",
      },
      ev,
      () => "2026-06-05T00:00:00Z",
    );
    appendEvent(
      {
        agent: "jen",
        round: 2,
        optionId: "B",
        payloadKind: "image",
        payloadRef: "art/b.png",
        verdict: "",
        group: "Board tiles",
      },
      ev,
      () => "2026-06-06T00:00:00Z",
    );
    const idx = readFileSync(buildSite(dir, { now: () => "2026-06-07T00:00:00Z" }), "utf8");
    assert.match(
      idx,
      /class="nav-folder sub"[^>]*><summary><span class="t">Board tiles<\/span><span class="nav-count">2<\/span>/,
      "two same-group rounds fold under one counted folder",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildSite writes index + per-page + per-round HTML and copies assets", () => {
  const root = makeTempDir("companion-site-");
  const dir = join(root, "docs", "companion");
  try {
    writePage(
      {
        slug: "art-mood",
        title: "Mood v2",
        author: "jen",
        status: "approved",
        blocks: [{ type: "prose", md: "**warmer**" }],
      },
      dir,
      () => "2026-06-03T00:00:00Z",
    );
    appendEvent(
      {
        agent: "civi",
        round: 5,
        optionId: "A",
        payloadKind: "image",
        payloadRef: "art/a.png",
        verdict: "pick",
      },
      join(dir, "decisions.events"),
      () => "2026-06-05T00:00:00Z",
    );
    const indexPath = buildSite(dir, { now: () => "2026-06-06T00:00:00Z" });
    assert.ok(existsSync(indexPath));
    assert.ok(existsSync(join(dir, "art-mood.html")));
    assert.ok(existsSync(join(dir, "round-5.html")));
    assert.ok(existsSync(join(dir, "assets", "companion.css")));
    assert.ok(existsSync(join(dir, "assets", "companion.js")));
    const idx = readFileSync(indexPath, "utf8");
    assert.match(idx, /Mood v2/);
    assert.match(idx, /Round 5/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildSite writes your-feedback.html (composer + fixed sidebar nav) and folds/withdraws replies everywhere", () => {
  const root = makeTempDir("companion-feedback-");
  const dir = join(root, "docs", "companion");
  try {
    const rp = join(dir, "replies.events");
    // A round with two replies on option "a": an amendment (edit) + a withdrawn one on "b".
    appendEvent(
      { agent: "jen", round: 3, optionId: "a", payloadKind: "image", payloadRef: "art/a.png" },
      join(dir, "decisions.events"),
      () => "2026-07-10T00:00:00Z",
    );
    appendReply({ id: "r1", scope: "round:3", ref: "a", comment: "first pass" }, rp, () => "1");
    appendReply(
      { id: "r2", scope: "round:3", ref: "a", amends: "r1", comment: "second pass" },
      rp,
      () => "2",
    );
    appendReply({ id: "r3", scope: "round:3", ref: "a", comment: "junk to drop" }, rp, () => "3");
    appendReply(
      { id: "r4", scope: "round:3", ref: "a", amends: "r3", withdrawn: true },
      rp,
      () => "4",
    );

    const indexPath = buildSite(dir, { now: () => "2026-07-11T00:00:00Z" });
    // the aggregated page exists with the persistent composer + an editable entry
    assert.ok(existsSync(join(dir, "your-feedback.html")), "your-feedback.html written");
    const fb = readFileSync(join(dir, "your-feedback.html"), "utf8");
    assert.match(fb, /class="fb-composer"/, "persistent composer present");
    assert.match(fb, /data-origin="composer"/);
    assert.match(fb, /data-amends="r2"/, "editable entry carries the amend handle");
    assert.match(fb, /second pass/, "shows the amended (final) content");
    assert.doesNotMatch(fb, /first pass/, "not the superseded content");
    assert.doesNotMatch(fb, /junk to drop/, "withdrawn entry absent from the page");

    // the fixed sidebar nav item points at it (on the index too)
    const idx = readFileSync(indexPath, "utf8");
    assert.match(idx, /class="nav-item feedback-nav"[^>]*href="your-feedback\.html"/);

    // the resolved fold reaches the ROUND page: final comment shows, withdrawn gone
    const roundHtml = readFileSync(join(dir, "round-3.html"), "utf8");
    assert.match(roundHtml, /second pass/);
    assert.doesNotMatch(roundHtml, /junk to drop/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildSite copies a companion.js that carries the amendment (data-amends) + withdraw handlers", () => {
  const root = makeTempDir("companion-fbjs-");
  const dir = join(root, "docs", "companion");
  try {
    buildSite(dir, { now: () => "2026-07-11T00:00:00Z" });
    const js = readFileSync(join(dir, "assets", "companion.js"), "utf8");
    assert.match(js, /dataset\.amends/, "send handler forwards the amend handle");
    assert.match(js, /fb-withdraw/, "withdraw control wired");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildSite serves companion.js as a CLASSIC script (file:// degrade path) and still copies the reply-queue helper for its served-path dynamic import", () => {
  const root = makeTempDir("companion-queuejs-");
  const dir = join(root, "docs", "companion");
  try {
    const indexPath = buildSite(dir, { now: () => "2026-07-07T00:00:00Z" });
    const html = readFileSync(indexPath, "utf8");
    assert.match(
      html,
      /<script src="assets\/companion\.js"><\/script>/,
      "classic script -- module scripts are blocked on file://",
    );
    assert.ok(
      !/<script type="module"/.test(html),
      'must never be type="module" (breaks the file:// degrade path)',
    );
    assert.ok(
      existsSync(join(dir, "assets", "companion-reply-queue.mjs")),
      "still copied -- needed by the served-path dynamic import",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildLinkInfo: env override always enables; else exists flag governs; default url", () => {
  assert.deepEqual(
    buildLinkInfo({ env: { COMPANION_BUILD_URL: "http://localhost:8068/" }, exists: false }),
    { url: "http://localhost:8068/", exists: true },
  );
  assert.deepEqual(buildLinkInfo({ env: {}, exists: true }), {
    url: "/.export/web/index.html",
    exists: true,
  });
  assert.deepEqual(buildLinkInfo({ env: {}, exists: false }), {
    url: "/.export/web/index.html",
    exists: false,
  });
});

test("renderIndex: Latest Build button + Recent Pages (newest 5, archived excluded)", () => {
  const es = [
    {
      kind: "page",
      id: "p1",
      title: "P1",
      author: "jen",
      date: "2026-06-01",
      status: "review",
      href: "p1.html",
      thumbs: [],
    },
    {
      kind: "page",
      id: "p2",
      title: "P2",
      author: "jen",
      date: "2026-06-02",
      status: "review",
      href: "p2.html",
      thumbs: [],
    },
    {
      kind: "page",
      id: "p3",
      title: "P3",
      author: "jen",
      date: "2026-06-03",
      status: "review",
      href: "p3.html",
      thumbs: [],
    },
    {
      kind: "page",
      id: "p4",
      title: "P4",
      author: "jen",
      date: "2026-06-04",
      status: "review",
      href: "p4.html",
      thumbs: [],
    },
    {
      kind: "page",
      id: "p5",
      title: "P5",
      author: "jen",
      date: "2026-06-05",
      status: "review",
      href: "p5.html",
      thumbs: [],
    },
    {
      kind: "page",
      id: "p6",
      title: "P6",
      author: "jen",
      date: "2026-06-06",
      status: "review",
      href: "p6.html",
      thumbs: [],
    },
    {
      kind: "page",
      id: "arch",
      title: "ArchivedOne",
      author: "jen",
      date: "2026-06-07",
      status: "review",
      href: "arch.html",
      thumbs: [],
      archived: true,
    },
  ];
  const html = renderIndex(es, {
    now: () => "2026-06-08T00:00:00Z",
    buildUrl: "/.export/web/index.html",
    buildExists: true,
  });
  assert.match(html, /class="home-build"/, "Latest Build button block present");
  assert.match(
    html,
    /class="build-link"[^>]*href="\/\.export\/web\/index\.html"/,
    "build link enabled with target href",
  );
  assert.match(html, /class="recent"/, "Recent Pages section present");
  // recent shows the 5 newest NON-archived (p6..p2), not p1 (too old), not the archived entry
  const recent = html.slice(html.indexOf('class="recent"'), html.indexOf('class="feed"'));
  for (const t of ["P6", "P5", "P4", "P3", "P2"]) assert.ok(recent.includes(t), `recent has ${t}`);
  assert.ok(!recent.includes("P1"), "6th-newest dropped from recent");
  assert.ok(!recent.includes("ArchivedOne"), "archived excluded from recent");
});

// --- Phase 1: lifecycle declutter (open decisions lead; reference shelved; superseded folded) ---
test("renderIndex Phase 1: open leads the feed, reference is off the home page, superseded folds, now is stamped", () => {
  const now = () => "2026-07-19T00:00:00Z";
  const es = [
    {
      kind: "round",
      id: "round-open",
      scope: "round:open",
      title: "OpenDecision",
      author: "jen",
      date: "2026-07-18",
      updatedAt: "2026-07-18T00:00:00Z",
      status: "review",
      href: "round-open.html",
      thumbs: [],
    },
    {
      kind: "session",
      id: "session-ref",
      scope: "session:ref",
      mode: "reference",
      title: "RefDoc",
      author: "civi",
      date: "2026-06-01",
      updatedAt: "2026-06-01T00:00:00Z",
      status: "awaiting-review",
      href: "session-ref.html",
      thumbs: [],
    },
    {
      kind: "round",
      id: "round-approved",
      scope: "round:approved",
      group: "Tile art",
      title: "ApprovedTile",
      author: "jen",
      date: "2026-07-01",
      updatedAt: "2026-07-05T00:00:00Z",
      status: "approved",
      href: "round-approved.html",
      thumbs: [],
    },
    {
      kind: "round",
      id: "round-prior",
      scope: "round:prior",
      group: "Tile art",
      title: "PriorTile",
      author: "jen",
      date: "2026-06-20",
      updatedAt: "2026-06-20T00:00:00Z",
      status: "review",
      href: "round-prior.html",
      thumbs: [],
    },
  ];
  const html = renderIndex(es, { now, lifecycleDays: 3 });
  // the feed slice runs from the feed div to the closed fold
  const feedStart = html.indexOf('<div class="feed">');
  const closedStart = html.indexOf('class="closed-fold"');
  const feed = html.slice(feedStart, closedStart);
  assert.ok(feed.includes("OpenDecision"), "the open decision leads the feed");
  assert.ok(feed.includes("ApprovedTile"), "the approved item stays visible in the feed");
  assert.ok(!feed.includes("PriorTile"), "the superseded prior is not in the open feed");
  assert.ok(!feed.includes("RefDoc"), "a reference doc is not in the open feed");
  // the Reference strip is gone from the home page entirely — reference docs stay reachable
  // through the sidebar (and their own URL), never as a home-page archive grid.
  assert.ok(!html.includes('class="reference"'), "no Reference section on the home page");
  assert.ok(!/>Reference</.test(html), "no Reference heading on the home page");
  assert.ok(
    html.includes('href="session-ref.html"'),
    "the reference doc is still linked (sidebar)",
  );
  // the collapsed Closed fold carries the superseded prior + the derived stamp
  assert.match(html, /<details class="closed-fold"><summary>Closed \/ superseded \(1\)<\/summary>/);
  assert.match(html, /derived as of 2026-07-19 00:00/, "the closed fold stamps the injected now");
  assert.ok(html.slice(closedStart).includes("PriorTile"), "the superseded prior is in the fold");
});

test("buildSite Phase 1: a reference-mode session shelves out of the attention feed", () => {
  const root = makeTempDir("companion-lifecycle-");
  const dir = join(root, "docs", "companion");
  try {
    mkdirSync(join(dir, "sessions"), { recursive: true });
    writeFileSync(
      join(dir, "sessions", "notes.session.json"),
      JSON.stringify({
        id: "notes",
        mode: "reference",
        agent: "civi",
        title: "ProjectNotes",
        updatedAt: "2026-06-01T00:00:00Z",
        blocks: [{ type: "prose", md: "just notes" }],
      }),
    );
    writeFileSync(
      join(dir, "sessions", "hud.session.json"),
      JSON.stringify({
        id: "hud",
        mode: "visual-choice",
        agent: "jen",
        title: "HudChoice",
        question: "which HUD?",
        updatedAt: "2026-07-18T00:00:00Z",
        options: [{ id: "a", label: "A", image: "art/a.webp", sourceType: "generated-concept" }],
      }),
    );
    const idx = readFileSync(buildSite(dir, { now: () => "2026-07-19T00:00:00Z" }), "utf8");
    assert.ok(!idx.includes('class="reference"'), "no Reference section on the home page");
    const feed = idx.slice(
      idx.indexOf('<div class="feed">'),
      idx.indexOf('<section class="browse"'),
    );
    assert.ok(!feed.includes("ProjectNotes"), "the reference session is not in the attention feed");
    assert.match(idx, /HudChoice/, "the fresh open decision is present");
    // the reference session still has its own page and is still linked from the Home browser
    assert.ok(existsSync(join(dir, "session-notes.html")), "the reference page is still built");
    assert.match(idx, /href="session-notes\.html"/, "the reference page is still reachable");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("renderIndex: muted Latest Build when no build exists", () => {
  const html = renderIndex([], {
    now: () => "2026-06-08T00:00:00Z",
    buildUrl: "/.export/web/index.html",
    buildExists: false,
  });
  assert.match(html, /build-link disabled/, "muted state when no build");
});

test("renderIndex: Recent orders by precise updatedAt, not just the day", () => {
  const es = [
    {
      kind: "page",
      id: "a",
      title: "AA",
      author: "jen",
      date: "2026-06-06",
      updatedAt: "2026-06-06T08:00:00Z",
      status: "review",
      href: "a.html",
      thumbs: [],
    },
    {
      kind: "page",
      id: "b",
      title: "BB",
      author: "jen",
      date: "2026-06-06",
      updatedAt: "2026-06-06T20:00:00Z",
      status: "review",
      href: "b.html",
      thumbs: [],
    },
  ];
  const html = renderIndex(es, { now: () => "2026-06-07T00:00:00Z" });
  const recent = html.slice(html.indexOf('class="recent"'), html.indexOf('class="feed"'));
  assert.ok(recent.indexOf("BB") < recent.indexOf("AA"), "later-in-day update sorts first");
  assert.match(recent, /2026-06-06 20:00/, "recent card shows the precise time");
});

test("renderPage shows the page's updated timestamp", () => {
  const html = renderPage(
    {
      slug: "p1",
      title: "P1",
      author: "jen",
      date: "2026-06-20",
      updatedAt: "2026-06-20T14:32:00Z",
      status: "review",
      blocks: [],
    },
    [
      {
        kind: "page",
        id: "p1",
        title: "P1",
        author: "jen",
        date: "2026-06-20",
        updatedAt: "2026-06-20T14:32:00Z",
        status: "review",
        href: "p1.html",
        thumbs: [],
      },
    ],
  );
  assert.match(html, /2026-06-20 14:32/);
});

test("renderRoundPage shows the round's latest-update timestamp", () => {
  const events = [
    {
      agent: "jen",
      round: 9,
      optionId: "a",
      payloadKind: "image",
      payloadRef: "art/a.png",
      ts: "2026-06-18T08:00:00Z",
    },
    {
      agent: "jen",
      round: 9,
      optionId: "b",
      payloadKind: "image",
      payloadRef: "art/b.png",
      ts: "2026-06-18T15:30:00Z",
    },
  ];
  const html = renderRoundPage("9", events);
  const header = html.slice(0, html.indexOf("round-grid"));
  assert.match(header, /2026-06-18 15:30/, "header reflects the most recent event, not the first");
  assert.ok(!header.includes("2026-06-18 08:00"), "header is not the first event's time");
});

test("renderPage actions bar: active -> Archive only; archived -> Unarchive + Delete", () => {
  const active = renderPage(
    { slug: "p1", title: "P1", author: "jen", date: "2026-06-01", status: "review", blocks: [] },
    [
      {
        kind: "page",
        id: "p1",
        title: "P1",
        author: "jen",
        date: "2026-06-01",
        status: "review",
        href: "p1.html",
        thumbs: [],
      },
    ],
  );
  assert.match(active, /class="entry-actions"[^>]*data-id="p1"[^>]*data-kind="page"/);
  assert.match(active, /ea-archive/);
  assert.ok(!/ea-delete/.test(active), "no delete on an active entry");

  const archived = renderPage(
    { slug: "p1", title: "P1", author: "jen", date: "2026-06-01", status: "review", blocks: [] },
    [
      {
        kind: "page",
        id: "p1",
        title: "P1",
        author: "jen",
        date: "2026-06-01",
        status: "review",
        href: "p1.html",
        thumbs: [],
        archived: true,
      },
    ],
  );
  assert.match(archived, /ea-unarchive/);
  assert.match(archived, /ea-delete/);
  assert.ok(!/ea-archive"/.test(archived), "no plain archive button once archived");
});

test("buildSite: an archived entry moves into the author's Archived folder and leaves the feed", () => {
  const root = makeTempDir("companion-arch-");
  const dir = join(root, "docs", "companion");
  try {
    writePage(
      { slug: "active-page", title: "ActivePage", author: "jen", status: "review", blocks: [] },
      dir,
      () => "2026-06-03T00:00:00Z",
    );
    writePage(
      { slug: "old-page", title: "OldPage", author: "jen", status: "review", blocks: [] },
      dir,
      () => "2026-06-02T00:00:00Z",
    );
    archive(dir, "old-page", () => "2026-06-05T00:00:00Z");
    const idx = readFileSync(buildSite(dir, { now: () => "2026-06-06T00:00:00Z" }), "utf8");
    assert.match(idx, /class="nav-folder archived"/, "an Archived sub-folder exists");
    assert.match(idx, /href="old-page\.html"/, "the archived page is still navigable");
    assert.match(idx, /Needs your attention \(1\)/, "only the active page is in the inbox feed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildSite: archived entries preserve their group hierarchy inside the Archived folder", () => {
  const root = makeTempDir("companion-archgrp-");
  const dir = join(root, "docs", "companion");
  try {
    const ev = join(dir, "decisions.events");
    appendEvent(
      {
        agent: "jen",
        round: 1,
        optionId: "A",
        payloadKind: "image",
        payloadRef: "art/a.png",
        verdict: "",
        group: "Board tiles",
      },
      ev,
      () => "2026-06-05T00:00:00Z",
    );
    appendEvent(
      {
        agent: "jen",
        round: 2,
        optionId: "B",
        payloadKind: "image",
        payloadRef: "art/b.png",
        verdict: "",
        group: "Board tiles",
      },
      ev,
      () => "2026-06-06T00:00:00Z",
    );
    archive(dir, "round-1", () => "2026-06-07T00:00:00Z");
    archive(dir, "round-2", () => "2026-06-07T00:00:00Z");
    const idx = readFileSync(buildSite(dir, { now: () => "2026-06-08T00:00:00Z" }), "utf8");
    const archivedFolder = idx.slice(idx.indexOf('class="nav-folder archived"'));
    assert.match(
      archivedFolder,
      /class="nav-folder sub"[^>]*><summary><span class="t">Board tiles<\/span><span class="nav-count">2<\/span>/,
      "the two archived rounds fold under their group inside Archived",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildSite surfaces AGENT CORE files (pinned, read-only, badged) + a Game Design section", () => {
  const root = makeTempDir("companion-core-");
  const dir = join(root, ".playdreams", "var", "companion"); // 3-deep so projectRootOf resolves the root
  try {
    mkdirSync(join(root, ".playdreams/var/jen"), { recursive: true });
    mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
    mkdirSync(join(root, "docs/features"), { recursive: true });
    writeFileSync(
      join(root, ".playdreams/var/jen/art-direction.json"),
      JSON.stringify({ artStyle: "vector" }),
    );
    writeFileSync(
      join(root, ".playdreams/var/state/game-pillars.json"),
      JSON.stringify({ pillars: ["cozy"] }),
    );
    writeFileSync(join(root, "docs/GDD.md"), "# GDD\ncore loop");
    writeFileSync(join(root, "docs/features/shop.md"), "# Shop");
    const idx = readFileSync(buildSite(dir, { now: () => "2026-06-27T00:00:00Z" }), "utf8");

    // AGENT CORE: badge present, pages generated, pinned nav item with the core class
    assert.match(idx, /AGENT CORE/);
    assert.match(idx, /class="nav-item core"/);
    assert.ok(
      existsSync(join(dir, "core-art-direction.html")) &&
        existsSync(join(dir, "core-game-pillars.html")),
    );
    // read-only: a generated core page has NO archive/delete controls
    assert.ok(!readFileSync(join(dir, "core-art-direction.html"), "utf8").includes("ea-archive"));
    // Game Design: home section + a sidebar group + the GDD/Features-Docs nav entries
    // + each feature PAGE (built, but reached through the Features Docs index, not the nav).
    assert.match(idx, /class="gamedesign"/);
    assert.match(idx, />Game Design<\/span>/, "Game Design sidebar group");
    assert.match(idx, />Features Docs</, "Features Docs nav entry present");
    assert.ok(
      existsSync(join(dir, "gdd.html")) &&
        existsSync(join(dir, "feature-shop.html")) &&
        existsSync(join(dir, "features.html")),
    );
    // the individual feature is NOT dumped into the sidebar (only via the index)
    assert.ok(
      !/href="feature-shop\.html"/.test(idx),
      "feature page is navHidden in the sidebar/home",
    );
    // core/design are reference, NOT inbox items — with no other entries the feed is empty
    assert.match(idx, /No decisions or pages yet/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildSite writes gallery.html (bGallery of the art roots) + a Gallery nav item with a count", () => {
  const root = makeTempDir("companion-gallery-");
  const dir = join(root, ".playdreams", "var", "companion"); // 3-deep so projectRootOf resolves the root
  try {
    mkdirSync(join(root, "art"), { recursive: true });
    writeFileSync(join(root, "art", "hero.png"), "x");
    mkdirSync(join(root, ".playdreams", "var", "jen"), { recursive: true });
    writeFileSync(
      join(root, ".playdreams", "var", "jen", "cost-ledger.jsonl"),
      `${JSON.stringify({ outcome: "pass", payloadRef: "art/hero.png", ts: "2026-07-15T00:00:00Z", prompt: "hero art" })}\n`,
    );
    const indexPath = buildSite(dir, { now: () => "2026-07-19T00:00:00Z" });
    assert.ok(existsSync(join(dir, "gallery.html")), "gallery.html written");
    const gal = readFileSync(join(dir, "gallery.html"), "utf8");
    assert.match(gal, /class="block gallery"/, "reuses the bGallery renderer");
    assert.match(
      gal,
      /class="g-img" src="\.\.\/\.\.\/\.\.\/art\/hero\.png"/,
      "the art asset appears",
    );
    assert.match(gal, /hero art/, "the ledger prompt is the caption");
    // the fixed sidebar nav item points at it (on the index too), with a count badge
    const idx = readFileSync(indexPath, "utf8");
    assert.match(idx, /class="nav-item gallery-nav"[^>]*href="gallery\.html"/);
    assert.match(
      idx,
      /gallery-nav[^>]*>[\s\S]*?class="nav-count">1</,
      "count badge reflects the one image",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildSite: gallery.html renders a friendly empty state when there is no art, nav item still present", () => {
  const root = makeTempDir("companion-gallery-empty-");
  const dir = join(root, ".playdreams", "var", "companion");
  try {
    const indexPath = buildSite(dir, { now: () => "2026-07-19T00:00:00Z" });
    assert.ok(existsSync(join(dir, "gallery.html")), "gallery page always exists");
    assert.match(readFileSync(join(dir, "gallery.html"), "utf8"), /No generated art yet/);
    const idx = readFileSync(indexPath, "utf8");
    assert.match(idx, /class="nav-item gallery-nav"[^>]*href="gallery\.html"/);
    assert.doesNotMatch(
      idx,
      /gallery-nav[^>]*>[\s\S]*?class="nav-count"/,
      "no count badge when empty",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("notifyText falls back to the local path when no public URL is known", () => {
  assert.match(notifyText({}), /\.playdreams\/var\/companion\/index\.html/);
});
test("notifyText uses an explicit public URL", () => {
  assert.match(
    notifyText({ COMPANION_CLOUDFLARE_PUBLIC_URL: "https://maj.companion.games.example" }),
    /https:\/\/maj\.companion\.games\.example/,
  );
});
test("notifyText derives the URL from subdomain + base domain", () => {
  assert.match(
    notifyText({
      COMPANION_CLOUDFLARE_SUBDOMAIN: "maj",
      COMPANION_CLOUDFLARE_BASE_DOMAIN: "games.example",
    }),
    /https:\/\/maj-companion\.games\.example/,
  );
});

// --- I043: publishing from a git WORKTREE ------------------------------------
// A page authored in a worktree refers to assets by project-relative path, but
// companion-serve serves the MAIN repo's root — so the images 404 unless someone
// copies them over by hand. syncWorktreeAssets is that copy, automated.
test("collectAssetRefs finds refs across pages, sessions and rounds (any nesting)", () => {
  const root = makeTempDir("companion-refs-");
  const dir = join(root, COMPANION_DIR);
  try {
    writePage(
      {
        slug: "art-mood",
        title: "Mood",
        author: "jen",
        blocks: [
          { type: "art-version", img: "art/v2.png" },
          { type: "gallery", items: [{ img: "art/g1.webp" }, { img: "art/g2.webp" }] },
          { type: "compare", a: "art/a.png", b: "art/b.png" },
          { type: "media", src: "art/loop.mp4", poster: "art/p.png" },
          { type: "prose", md: "see [docs](https://x.io/a.png)" },
        ],
      },
      dir,
      () => "2026-07-06T00:00:00Z",
    );
    mkdirSync(join(dir, "sessions"), { recursive: true });
    writeFileSync(
      join(dir, "sessions", "s1.session.json"),
      JSON.stringify({
        id: "s1",
        mode: "visual-choice",
        options: [{ id: "a", image: "art/opt-a.png", context: "art/opt-a-ctx.png" }],
      }),
    );
    appendEvent(
      { agent: "jen", round: 1, optionId: "A", payloadKind: "image", payloadRef: "art/r1.png" },
      join(dir, "decisions.events"),
      () => "2026-07-06T00:00:00Z",
    );
    const refs = collectAssetRefs(dir);
    assert.deepEqual(refs, [
      "art/a.png",
      "art/b.png",
      "art/g1.webp",
      "art/g2.webp",
      "art/loop.mp4",
      "art/opt-a-ctx.png",
      "art/opt-a.png",
      "art/p.png",
      "art/r1.png",
      "art/v2.png",
    ]);
    assert.ok(
      !refs.some((r) => r.startsWith("http")),
      "remote urls are never treated as copyable refs",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("syncWorktreeAssets copies only the refs the served root is missing", () => {
  const served = makeTempDir("companion-served-");
  const worktree = makeTempDir("companion-worktree-");
  const dir = join(served, COMPANION_DIR);
  try {
    writePage(
      {
        slug: "art-mood",
        title: "Mood",
        author: "jen",
        blocks: [
          { type: "art-version", img: "art/here.png" },
          { type: "art-version", img: "art/only-in-worktree.png" },
          { type: "art-version", img: "art/nowhere.png" },
        ],
      },
      dir,
      () => "2026-07-06T00:00:00Z",
    );
    mkdirSync(join(served, "art"), { recursive: true });
    writeFileSync(join(served, "art", "here.png"), "SERVED");
    mkdirSync(join(worktree, "art"), { recursive: true });
    writeFileSync(join(worktree, "art", "only-in-worktree.png"), "WT");
    writeFileSync(join(worktree, "art", "here.png"), "WT-NEWER");

    const r = syncWorktreeAssets({ dir, from: worktree });
    assert.deepEqual(r.copied, ["art/only-in-worktree.png"]);
    assert.deepEqual(r.present, ["art/here.png"]);
    assert.deepEqual(
      r.missing,
      ["art/nowhere.png"],
      "refs neither tree has are reported, not hidden",
    );
    assert.equal(readFileSync(join(served, "art", "only-in-worktree.png"), "utf8"), "WT");
    assert.equal(
      readFileSync(join(served, "art", "here.png"), "utf8"),
      "SERVED",
      "an asset already on the served root is never overwritten",
    );
  } finally {
    rmSync(served, { recursive: true, force: true });
    rmSync(worktree, { recursive: true, force: true });
  }
});

test("syncWorktreeAssets refuses refs that escape the served root, and needs a source", () => {
  const served = makeTempDir("companion-escape-");
  const worktree = makeTempDir("companion-escape-wt-");
  const dir = join(served, COMPANION_DIR);
  try {
    writePage(
      {
        slug: "art-mood",
        title: "Mood",
        author: "jen",
        blocks: [
          { type: "art-version", img: "../outside.png" },
          { type: "art-version", img: "/abs/x.png" },
        ],
      },
      dir,
      () => "2026-07-06T00:00:00Z",
    );
    assert.deepEqual(collectAssetRefs(dir), []);
    assert.throws(() => syncWorktreeAssets({ dir }), /`from`/);
    const r = syncWorktreeAssets({ dir, from: worktree });
    assert.deepEqual(r.copied, []);
  } finally {
    rmSync(served, { recursive: true, force: true });
    rmSync(worktree, { recursive: true, force: true });
  }
});

// --- I044: an unsent notify is never silent ----------------------------------
test("notifyUrl names where the human must go, and notifyText embeds it", () => {
  const url = notifyUrl({});
  assert.match(url, /companion/);
  assert.ok(notifyText({}).includes(url));
});
