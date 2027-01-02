import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderBlock } from "./companion-blocks.mjs";

// Structural guards on the ONE owned Companion stylesheet. These two bugs were both
// invisible to every existing test (the HTML was correct; the CSS was not), so they
// are checked in CODE rather than left to a reviewer's eye:
//   I099 — a BARE `.gallery` grid rule also matched the standalone Gallery page's
//          <body class="gallery">, rendering the whole document at ~1/3 viewport width.
//   I041 — `.g-item .g-img{width:100%}` stretched a portrait capture to the full
//          column width in a 1-column gallery (the screen-review layout).

const CSS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "companion-assets", "companion.css"),
  "utf8",
);

// Minimal CSS rule walker: flattens at-rules (@media) so every style rule in the
// file is inspected, wherever it sits. Returns [{selector, decls, at}].
function parseRules(css) {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [];
  const walk = (text, at) => {
    let i = 0;
    let prelude = "";
    while (i < text.length) {
      const ch = text[i];
      if (ch === "{") {
        let depth = 1;
        let j = i + 1;
        for (; j < text.length && depth > 0; j++) {
          if (text[j] === "{") depth++;
          else if (text[j] === "}") depth--;
        }
        const body = text.slice(i + 1, j - 1);
        const sel = prelude.trim();
        if (sel.startsWith("@")) walk(body, sel);
        else if (sel) out.push({ selector: sel, decls: body.trim(), at });
        prelude = "";
        i = j;
        continue;
      }
      if (ch === ";" && !prelude.trim().startsWith("@")) prelude = "";
      else prelude += ch;
      i++;
    }
  };
  walk(src, "");
  return out;
}

// The rightmost compound selector — the part that decides which ELEMENT the rule
// styles (`body.gallery .block.gallery` styles `.block.gallery`, not body).
function rightmost(selector) {
  return selector
    .trim()
    .split(/\s*[>+~]\s*|\s+/)
    .pop();
}

const RULES = parseRules(CSS);

test("stylesheet parses into rules (guard against a broken walker silently passing)", () => {
  assert.ok(RULES.length > 100, `expected many rules, got ${RULES.length}`);
  assert.ok(
    RULES.some((r) => r.selector === ".block.gallery"),
    "the scoped gallery grid rule exists",
  );
  assert.ok(
    RULES.some((r) => r.at.startsWith("@media")),
    "at-rules are flattened, not skipped",
  );
});

test('I099: no gallery rule targets a bare .gallery element (which is also <body class="gallery">)', () => {
  const offenders = [];
  for (const r of RULES) {
    for (const sel of r.selector.split(",")) {
      const last = rightmost(sel);
      if (/\.gallery\b/.test(last) && !/\.block\b/.test(last))
        offenders.push(`${r.at ? r.at + " " : ""}${sel.trim()}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `gallery rules must be scoped to .block.gallery — these also match <body class="gallery">:\n${offenders.join("\n")}`,
  );
});

test("I099: the scoped selector still matches what the gallery renderer actually emits", () => {
  const html = renderBlock({ type: "gallery", cols: 4, items: [{ img: "art/a.png" }] }, "p");
  assert.match(html, /class="block gallery"/, "bGallery emits BOTH classes");
  const grid = RULES.filter((r) =>
    r.selector.split(",").some((s) => rightmost(s) === ".block.gallery"),
  );
  assert.ok(grid.length, "a .block.gallery grid rule exists");
  assert.ok(
    grid.some((r) => /grid-template-columns/.test(r.decls)),
    "…and it lays the block out as a grid",
  );
});

test("I099: the standalone Gallery page lifts the reading measure (contact sheet, not a column)", () => {
  const page = RULES.find((r) => r.selector.trim() === "body.gallery .content>*");
  assert.ok(page, "body.gallery .content>* rule exists");
  assert.match(page.decls, /max-width:\s*none/);
});

test("I111: a sized .play-frame has no forced aspect ratio; only an unsized one keeps 16:9", () => {
  const frame = RULES.filter((r) =>
    r.selector.split(",").some((s) => rightmost(s) === ".play-frame"),
  );
  assert.ok(frame.length, ".play-frame rule exists");
  const forced = frame.filter((r) => /aspect-ratio|height:\s*auto/.test(r.decls));
  assert.deepEqual(
    forced.map((r) => r.selector),
    [],
    "aspect-ratio/height:auto on a bare .play-frame overrides the block's height attribute (portrait picker squashed to 16:9)",
  );
  const unsized = RULES.find((r) => /\.play-frame:not\(\[height\]\)/.test(r.selector));
  assert.ok(unsized, "a .play-frame:not([height]) fallback rule exists");
  assert.match(unsized.decls, /aspect-ratio:\s*16\s*\/\s*9/);
});

test("I111: the play block emits a height attribute only when the block gives one", () => {
  const unsized = renderBlock({ type: "play", src: "export/web/index.html" }, "p");
  assert.doesNotMatch(unsized, /<iframe[^>]*\sheight="/, "unsized → CSS 16:9 fallback applies");
  const sized = renderBlock({ type: "play", src: "x/index.html", width: 405, height: 720 }, "p");
  assert.match(sized, /<iframe[^>]*\sheight="720"/);
});

test("I041: gallery images size by natural width capped in vh, never width:100%", () => {
  const rules = RULES.filter((r) => r.selector.split(",").some((s) => rightmost(s) === ".g-img"));
  assert.ok(rules.length, ".g-img rule exists");
  const decls = rules.map((r) => r.decls).join(";");
  assert.match(decls, /max-height:\s*\d+(\.\d+)?vh/, "capped by a viewport height");
  assert.match(decls, /max-width:\s*100%/, "still shrinks to fit its cell");
  assert.doesNotMatch(
    decls,
    /(^|[;{\s])width:\s*100%/,
    "width:100% is what blew a 720x1280 portrait capture up to the column width",
  );
});
