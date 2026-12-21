import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  ASSET_PREFIX,
  assetUrl,
  feedback,
  fmtStamp,
  fold,
  genPrompt,
  genStamp,
  headline,
  inContext,
  mdToHtml,
  renderBlock,
  renderBlocks,
  splitHeadline,
} from "./companion-blocks.mjs";
import { COMPANION_DIR } from "./paths.mjs";

test("mdToHtml handles headings, bold/italic/code, links, lists, paragraphs", () => {
  const h = mdToHtml(
    "# Title\n\nsome **bold** and *italic* and `code`\n\n- one\n- two\n\n[link](https://x.io)",
  );
  assert.match(h, /<h1>Title<\/h1>/);
  assert.match(h, /<strong>bold<\/strong>/);
  assert.match(h, /<em>italic<\/em>/);
  assert.match(h, /<code>code<\/code>/);
  assert.match(h, /<ul>\n<li>one<\/li>\n<li>two<\/li>\n<\/ul>/);
  assert.match(h, /<a href="https:\/\/x\.io">link<\/a>/);
});

test("mdToHtml renders GFM pipe tables with alignment and inline cells", () => {
  const md = [
    "| Name | Role | Notes |",
    "|:-----|:----:|------:|",
    "| Civi | **design** | core loop |",
    "| Jen  | art  | `palette` |",
  ].join("\n");
  const h = mdToHtml(md);
  assert.match(h, /<table>/);
  assert.match(h, /<thead>[\s\S]*<th[^>]*>Name<\/th>/);
  assert.match(h, /<th style="text-align:center">Role<\/th>/);
  assert.match(h, /<th style="text-align:right">Notes<\/th>/);
  assert.match(h, /<td style="text-align:left">Civi<\/td>/);
  assert.match(h, /<strong>design<\/strong>/, "inline markdown works inside cells");
  assert.match(h, /<code>palette<\/code>/);
  assert.ok(!/\| Name \|/.test(h), "raw pipe row consumed");
});

test("mdToHtml handles ordered lists, blockquotes, hr, and markdown images", () => {
  const h = mdToHtml("1. first\n2. second\n\n> a quote\n\n---\n\n![hero](art/hero.gif)");
  assert.match(h, /<ol>\n<li>first<\/li>\n<li>second<\/li>\n<\/ol>/);
  assert.match(h, /<blockquote>a quote<\/blockquote>/);
  assert.match(h, /<hr\s*\/?>/);
  assert.match(
    h,
    /<img[^>]+src="\.\.\/\.\.\/\.\.\/art\/hero\.gif"[^>]*alt="hero"/,
    "md image is project-relative + animates",
  );
});

test("mdToHtml strips leading YAML frontmatter (design docs)", () => {
  const h = mdToHtml("---\ntitle: GDD\nstatus: draft\n---\n\n# Heading\n\nbody");
  assert.match(h, /<h1>Heading<\/h1>/);
  assert.ok(!/title: GDD/.test(h), "frontmatter not rendered as a paragraph");
  assert.ok(!/<hr/.test(h), "leading --- is frontmatter, not a rule");
});

test("document block renders a high-contrast paper surface with a table", () => {
  const md = "# Spec\n\n| A | B |\n|---|---|\n| 1 | 2 |";
  const h = renderBlock({ type: "document", md }, "p");
  assert.match(h, /<article class="block document">/);
  assert.match(h, /<h1>Spec<\/h1>/);
  assert.match(h, /<table>/);
});

test("table cells escape HTML and neutralize javascript links", () => {
  const md = "| h |\n|---|\n| <script>x</script> [a](javascript:1) |";
  const h = mdToHtml(md);
  assert.ok(!/<script>x<\/script>/.test(h), "cell html escaped");
  assert.match(h, /&lt;script&gt;/);
  assert.ok(!/javascript:/.test(h), "js link neutralized in cell");
});

test("mdToHtml neutralizes javascript: links and escapes HTML", () => {
  const h = mdToHtml("[x](javascript:alert(1)) and <script>evil</script>");
  assert.ok(!/javascript:/.test(h), "javascript: href dropped");
  assert.match(h, /href="#"/);
  assert.ok(!/<script>evil<\/script>/.test(h), "raw html escaped");
  assert.match(h, /&lt;script&gt;/);
});

test("art-version renders version + current badge, history, and a review control", () => {
  const html = renderBlock(
    {
      type: "art-version",
      img: "art/v2.png",
      ref: "art/v2.png",
      version: 2,
      current: true,
      caption: "warmer",
      history: [{ img: "art/v1.png", version: 1, note: "clinical" }],
    },
    "page:art-mood",
  );
  assert.match(html, /class="block art"/);
  assert.match(html, /src="\.\.\/\.\.\/\.\.\/art\/v2\.png"/, "project-relative ref prefixed");
  assert.match(html, /v2/);
  assert.match(html, /class="cur">current/);
  assert.match(html, /<details class="history"><summary>1 earlier<\/summary>/);
  assert.match(html, /class="review" data-scope="page:art-mood" data-ref="art\/v2\.png"/);
  assert.match(html, /data-v="approve"/);
});

test("compare supports slider and side-by-side; gallery sets --cols", () => {
  const slider = renderBlock(
    { type: "compare", mode: "slider", a: "art/a.png", b: "art/b.png", labelA: "v1", labelB: "v2" },
    "p",
  );
  assert.match(slider, /class="cmp slider"/);
  assert.match(slider, /class="c-range"/);
  const sbs = renderBlock({ type: "compare", a: "art/a.png", b: "art/b.png" }, "p");
  assert.match(sbs, /class="cmp sbs"/);
  assert.ok(!/c-range/.test(sbs), "no slider in side-by-side");
  const gal = renderBlock(
    { type: "gallery", cols: 4, items: [{ img: "art/a.png" }, { img: "art/b.png" }] },
    "p",
  );
  assert.match(gal, /--cols:4/);
  assert.match(gal, /class="g-item"/);
});

test("compare choose:true renders per-side Choose controls that record the winning side", () => {
  const html = renderBlock(
    {
      type: "compare",
      a: "art/a.png",
      b: "art/b.png",
      labelA: "warm",
      labelB: "cool",
      choose: true,
    },
    "round:2",
  );
  assert.match(html, /data-v="choose:warm"/);
  assert.match(html, /data-v="choose:cool"/);
  assert.match(html, /Choose warm/);
  assert.match(html, /Choose cool/);
  assert.match(html, /data-v="neither"/);
  assert.match(html, /data-scope="round:2"/);
  // a plain compare (no choose) keeps the single approve / request-changes control — backward compatible
  const plain = renderBlock({ type: "compare", a: "art/a.png", b: "art/b.png" }, "p");
  assert.match(plain, /data-v="approve"/);
  assert.ok(!/Choose /.test(plain), "no Choose buttons without choose:true");
});

test('reply controls use a multi-line <textarea class="cm"> (reviewControl + choiceControl)', () => {
  // reviewControl — via an art-version block
  const art = renderBlock(
    { type: "art-version", img: "art/v2.png", ref: "art/v2.png", caption: "warmer" },
    "page:art-mood",
  );
  assert.match(art, /<textarea class="cm"/, "reviewControl renders a multi-line textarea");
  assert.doesNotMatch(art, /<input class="cm"/, "reviewControl no longer uses a single-line input");
  // choiceControl — via a compare block with choose:true
  const cmp = renderBlock(
    {
      type: "compare",
      a: "art/a.png",
      b: "art/b.png",
      labelA: "warm",
      labelB: "cool",
      choose: true,
    },
    "round:2",
  );
  assert.match(cmp, /<textarea class="cm"/, "choiceControl renders a multi-line textarea");
  assert.doesNotMatch(cmp, /<input class="cm"/, "choiceControl no longer uses a single-line input");
});

test("media picks <video> for mp4 and <img> for gif; review:false omits the control", () => {
  const vid = renderBlock({ type: "media", src: "art/clip.mp4", poster: "art/p.png" }, "p");
  assert.match(vid, /<video class="media-vid"/);
  assert.match(vid, /poster="\.\.\/\.\.\/\.\.\/art\/p\.png"/);
  const gif = renderBlock({ type: "media", src: "art/loop.gif", review: false }, "p");
  assert.match(gif, /<img class="media-img"/);
  assert.ok(!/class="review"/.test(gif), "review:false suppresses control");
});

test("diagram prefers pre-rendered svg, falls back to a labelled code block for raw mermaid", () => {
  const svg = renderBlock(
    { type: "diagram", svg: "docs/companion/diagrams/flow.svg", caption: "flow" },
    "p",
  );
  assert.match(
    svg,
    /<img class="dia" src="\.\.\/\.\.\/\.\.\/docs\/companion\/diagrams\/flow\.svg"/,
  );
  const mer = renderBlock({ type: "diagram", mermaid: "graph TD; A-->B" }, "p");
  assert.match(mer, /class="mermaid-src"/);
  assert.match(mer, /graph TD; A--&gt;B/);
});

test("renderBlocks escapes untrusted captions (no injection) and flags unknown blocks", () => {
  const html = renderBlocks(
    [{ type: "art-version", img: "a.png", caption: "<img onerror=1 src=x>" }, { type: "bogus" }],
    "p",
  );
  assert.ok(!/<img onerror=1/.test(html), "caption html escaped");
  assert.match(html, /unknown block: bogus/);
});

test("fold: short text inline; long text folds the overflow into <details>, escaped", () => {
  assert.equal(fold("short"), "short");
  assert.ok(!/details/.test(fold("a".repeat(300))), "exactly 300 is not folded");
  const long = fold("x".repeat(300) + "TAILTEXT");
  assert.match(long, /<details class="more"><summary>… more<\/summary>TAILTEXT<\/details>/);
  assert.ok(!/<script>/.test(fold("<script>".repeat(60))), "escaped even when folded");
});

test("feedback: own tinted container under the asset — pin number, verdict pill, folded comment, timestamp", () => {
  const replies = [
    {
      ts: "2026-06-13T09:30:00Z",
      ref: "a",
      verdict: "changes",
      comment: "too dark",
      anchor: { x: 0.5, y: 0.5 },
    },
    { ts: "2026-06-13T10:00:00Z", ref: "a", verdict: "", comment: "y".repeat(305) },
    { ref: "b", verdict: "approve", comment: "other asset" },
  ];
  const html = feedback("a", replies);
  assert.match(
    html,
    /<div class="fb-wrap"><div class="fb-h">comments<\/div><ol class="fb">/,
    "own labelled container",
  );
  assert.match(html, /<b class="pin-n">1<\/b>/, "anchored reply gets a pin number");
  assert.match(html, /<span class="pill">changes<\/span>/);
  assert.match(html, /too dark/);
  assert.match(html, /<time class="fb-at">2026-06-13 09:30<\/time>/, "comment carries date + time");
  assert.match(html, /<details class="more">/, "long comment folds");
  assert.ok(!/other asset/.test(html), "only replies for this ref");
  assert.equal(feedback("zzz", replies), "", "no matching replies -> empty");
});

test("genPrompt: own foldable container, collapsed by default; empty when absent", () => {
  assert.equal(genPrompt(""), "");
  assert.equal(genPrompt(null), "");
  const p = genPrompt("an isometric ruby tile, flat key");
  assert.match(
    p,
    /<details class="gen-prompt"><summary>prompt<\/summary>/,
    "foldable prompt container",
  );
  assert.match(p, /class="gp-body">an isometric ruby tile/);
  assert.ok(!/ open/.test(p.slice(0, 30)), "collapsed by default");
});

test("inContext: target-screen preview under a candidate, empty when absent", () => {
  assert.equal(inContext(""), "");
  const c = inContext("art/screen-shop.png", "Shop");
  assert.match(c, /class="in-context"/);
  assert.match(c, /class="ctx-img" src="\.\.\/\.\.\/\.\.\/art\/screen-shop\.png"/);
  assert.match(c, /in context: Shop/);
});

test("fmtStamp + genStamp: ISO -> 'YYYY-MM-DD HH:MM'; genStamp labels it 'generated'", () => {
  assert.equal(fmtStamp("2026-06-13T14:05:00Z"), "2026-06-13 14:05");
  assert.equal(fmtStamp(""), "");
  assert.equal(genStamp(""), "");
  assert.match(
    genStamp("2026-06-13T14:05:00Z"),
    /<span class="gen-at">generated 2026-06-13 14:05<\/span>/,
  );
});

test("splitHeadline: short text passes through unchanged (no rest)", () => {
  assert.deepEqual(splitHeadline("Pick a Tile Back"), { head: "Pick a Tile Back", rest: "" });
  assert.deepEqual(splitHeadline("Gate A — Production Tile Sample"), {
    head: "Gate A — Production Tile Sample",
    rest: "",
  });
  assert.deepEqual(splitHeadline(""), { head: "", rest: "" });
});

test("splitHeadline: a paragraph title is capped to a glanceable head + the rest", () => {
  const para =
    "Two candidate face-down tile backs carrying the soft cloud-corner motif from your reference photos, rendered in our Jade emerald. Both replace the old quatrefoil seal.";
  const { head, rest } = splitHeadline(para);
  assert.ok(head.length <= 60, `head is short (${head.length}): ${head}`);
  assert.ok(head.endsWith("…"), "hard-capped head ends with an ellipsis");
  assert.ok(rest.length > 0 && para.endsWith("seal."), "the descriptive remainder is preserved");
  assert.ok(!rest.startsWith("…"));
});

test("splitHeadline: breaks cleanly at the first sentence when one fits (no ellipsis)", () => {
  const q =
    "Which direction reads better in combat — the framed HUD or the integrated one? Pick A or B below, or request changes with detailed notes and I will iterate.";
  const { head, rest } = splitHeadline(q, { maxChars: 96, maxWords: 16 });
  assert.equal(
    head,
    "Which direction reads better in combat — the framed HUD or the integrated one?",
  );
  assert.match(rest, /^Pick A or B/);
  assert.ok(!head.endsWith("…"), "a clean sentence break has no ellipsis");
});

test("headline returns just the short head", () => {
  assert.equal(headline("Pick a Tile Back"), "Pick a Tile Back");
  assert.ok(headline("a".repeat(200)).length <= 60);
});

test("art-version / gallery / media show a generated stamp when generatedAt is given", () => {
  const av = renderBlock(
    {
      type: "art-version",
      img: "art/v2.png",
      caption: "warmer",
      generatedAt: "2026-06-13T08:00:00Z",
    },
    "p",
  );
  assert.match(av, /class="gen-at">generated 2026-06-13 08:00/);
  const gal = renderBlock(
    { type: "gallery", items: [{ img: "art/a.png", generatedAt: "2026-06-13T08:00:00Z" }] },
    "p",
  );
  assert.match(gal, /class="gen-at"/);
});

// --- I060: the asset prefix is DERIVED from the served dir depth, not hardcoded ---
// A hardcoded literal 404'd every asset the day the site moved from docs/companion/
// (2 deep) to .playdreams/var/companion/ (3 deep). These tests fail if the depth and
// the prefix ever disagree again — they resolve the prefix against the REAL companion
// path instead of restating it.
test("assetUrl prefix round-trips: <companion dir>/<prefix>/<ref> lands back at the project root", () => {
  const root = process.platform === "win32" ? "C:proj" : "/proj";
  const url = assetUrl("art/hero.png").replace(/&amp;/g, "&");
  assert.ok(!url.startsWith("/"), "project-relative refs stay relative");
  assert.equal(
    resolve(root, COMPANION_DIR, url),
    resolve(root, "art/hero.png"),
    `prefix "${ASSET_PREFIX}" does not climb out of "${COMPANION_DIR}"`,
  );
});

test("ASSET_PREFIX has exactly one '../' per segment of the served companion dir", () => {
  const depth = COMPANION_DIR.replaceAll("\\", "/").split("/").filter(Boolean).length;
  assert.equal(ASSET_PREFIX, "../".repeat(depth));
  assert.ok(depth >= 1, "the companion dir is never the project root itself");
});

test("absolute / remote refs are never prefixed", () => {
  assert.equal(assetUrl("https://x.io/a.png"), "https://x.io/a.png");
  assert.equal(assetUrl("/abs/a.png"), "/abs/a.png");
});
