// pattern-check: the per-screen UI pattern spec (schema + decidable rules) and the competitor-study
// board (patterns.md + CREDITS.md + one image folder per competitor).
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readScreenFlows, seedPatternSpec } from "./lib/gdk-screen-flows.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  BOARD_SECTIONS,
  checkBoard,
  checkPatternSpec,
  main,
  PATTERN_SCHEMA_PATH,
  parsePatternsMd,
} from "./pattern-check.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(readFileSync(PATTERN_SCHEMA_PATH, "utf8"));

function project() {
  const root = makeTempDir("pattern-");
  const img = join(root, ".playdreams", ".cache", "pd-gdk", "screens", "1.4.0", "casual", "puzzle");
  mkdirSync(img, { recursive: true });
  writeFileSync(join(img, "match-3-1.webp"), "webp");
  return root;
}

function good() {
  return {
    schema_version: 1,
    screen: "shop",
    genre: "casual/puzzle/match-3",
    screen_type: "shop",
    presentation: "modal",
    layout: "Title bar, a 2-column offer grid, a close button top-right.",
    hierarchy: ["best-value offer", "other offers", "close"],
    states: [
      { id: "default", need: "required", elements: ["shop_grid"] },
      { id: "loading", need: "required", elements: ["shop_spinner"] },
      { id: "empty", need: "n/a", why: "the catalogue ships with the build" },
      { id: "error", need: "required", elements: ["shop_error", "shop_retry"] },
    ],
    entry: [{ from: "map", trigger: "coin counter tap" }],
    exit: [{ to: "back", trigger: "close" }],
    monetization_hook: { type: "iap", note: "offer cards" },
    patterns: ["shop-offer-card", "currency-bar"],
    pattern_not_pixels: {
      borrowed: ["best value pinned first"],
      must_differ: ["card art, palette and frame shapes"],
    },
    sources: [
      {
        id: "gdk:casual/puzzle/match-3#1",
        path: ".playdreams/.cache/pd-gdk/screens/1.4.0/casual/puzzle/match-3-1.webp",
      },
    ],
  };
}

test("a complete pattern spec whose source image exists passes", () => {
  assert.deepEqual(checkPatternSpec(good(), schema, { root: project() }), []);
});

test("each decidable rule fails on its own defect", () => {
  const root = project();
  const state = (s, id) => s.states.find((x) => x.id === id);
  const cases = [
    [(s) => (s.layout = " "), /layout/],
    [(s) => (s.hierarchy = ["offer"]), /hierarchy/],
    [(s) => delete state(s, "loading").elements, /states\.loading: required/],
    [(s) => delete state(s, "empty").why, /states\.empty: n\/a needs a why/],
    [(s) => (s.states = s.states.filter((x) => x.id !== "error")), /decide "error"/],
    [(s) => s.states.push({ id: "empty", need: "n/a", why: "x" }), /"empty" is listed twice/],
    [(s) => s.states.push({ id: "sold-out", need: "n/a", why: "x" }), /not in enum/],
    [(s) => (s.exit = []), /exit/],
    [(s) => (s.monetization_hook = { type: "rewarded-ad" }), /monetization_hook\.note/],
    [(s) => (s.monetization_hook = { type: "offer", note: "x" }), /not in enum/],
    [(s) => (s.screen_type = "store"), /not in enum/],
    [(s) => (s.pattern_not_pixels.must_differ = [" "]), /must_differ/],
    [(s) => (s.sources = []), /sources: cite/],
    [(s) => (s.sources[0].path = "refs/missing.png"), /does not exist/],
    [(s) => (s.sources[0].id = "bloons"), /does not match pattern/],
    [(s) => (s.presentation = "popup"), /not in enum/],
  ];
  for (const [mutate, re] of cases) {
    const s = good();
    mutate(s);
    assert.match(checkPatternSpec(s, schema, { root }).join("\n"), re, String(re));
  }
});

test("the enums are pd-gdk's (ui-content-lib.mjs), so a flow screen seeds a spec", () => {
  const p = schema.properties;
  assert.deepEqual(p.presentation.enum, ["page", "modal", "sheet"]);
  assert.deepEqual(p.states.items.properties.id.enum, [
    "default",
    "loading",
    "empty",
    "locked",
    "claimed",
    "error",
    "offline",
    "insufficient-funds",
    "cooldown",
    "completed",
  ]);
  assert.deepEqual(p.monetization_hook.properties.type.enum, [
    "none",
    "iap",
    "rewarded-ad",
    "interstitial",
    "soft-currency-sink",
    "hard-currency-sink",
    "subscription",
    "pass",
  ]);
  assert.equal(p.screen_type.enum.length, 21);
  assert.ok(p.screen_type.enum.includes("store-art"));
});

test("a seed from a flow screen is schema-valid and fails only on Jen's half", () => {
  const flows = readScreenFlows({
    genre_id: "casual/puzzle/match-3",
    schema_version: 1,
    flows: [
      {
        id: "store",
        kind: "shop",
        screens: [
          {
            id: "shop",
            screen_type: "shop",
            presentation: "modal",
            states: [
              { id: "default", shows: "offers" },
              { id: "insufficient-funds", shows: "…" },
            ],
            entry: [{ from: "flow:core-loop", trigger: "coin bar" }],
            exit: [{ to: "back", trigger: "close" }],
            monetization_hook: { type: "iap", note: "offer cards" },
            patterns: ["shop-offer-card"],
            pattern_not_pixels: "Keep the pinned best value.",
          },
        ],
      },
    ],
  });
  const { seed } = seedPatternSpec(flows, "shop");
  const errors = checkPatternSpec(seed, schema, { root: project() });
  assert.deepEqual(
    errors.map((e) => e.split(":")[0]),
    [
      "layout",
      "hierarchy",
      "states.default",
      "states.insufficient-funds",
      "states.loading",
      "states.empty",
      "states.error",
      "pattern_not_pixels.borrowed",
      "pattern_not_pixels.must_differ",
      "sources",
    ],
  );
});

test("patterns[] ids are checked only when a vocabulary is given", () => {
  const root = project();
  assert.deepEqual(checkPatternSpec(good(), schema, { root }), []);
  const live = ["shop-offer-card", "currency-bar"];
  assert.deepEqual(checkPatternSpec(good(), schema, { root, vocabulary: live }), []);
  assert.match(
    checkPatternSpec(good(), schema, { root, vocabulary: ["shop-offer-card"] }).join("\n"),
    /"currency-bar" is not a live pd-gdk UI pattern/,
  );
});

function board({ competitors = ["alpha", "beta", "gamma"], md } = {}) {
  const dir = join(makeTempDir("board-"), "refs", "shop-study");
  mkdirSync(dir, { recursive: true });
  for (const c of competitors) {
    mkdirSync(join(dir, c), { recursive: true });
    for (const n of [1, 2]) writeFileSync(join(dir, c, `${n}.png`), "png");
  }
  const lines = [
    "# Shop study",
    "",
    "## Competitors",
    ...competitors.map((c) => `- ${c} — ${c.toUpperCase()} Game (2 screens)`),
    "",
    "## Table stakes",
    `- Best value pinned first [${competitors.slice(0, 2).join(", ")}]`,
    "",
    "## Edge features",
    `- Countdown on every card [${competitors[0]}]`,
    "",
    "## Common weaknesses",
    `- Close button hidden for 3 s [${competitors[1]}]`,
    "",
    "## Saturation",
    `Stopped after ${competitors.length * 2} screens; the last 3 changed no conclusion.`,
  ];
  writeFileSync(join(dir, "patterns.md"), md ?? lines.join("\n"));
  writeFileSync(join(dir, "CREDITS.md"), competitors.map((c) => `- ${c}: store page`).join("\n"));
  return dir;
}

test("a complete board passes", () => {
  assert.deepEqual(checkBoard(board()), []);
});

test("board rules: competitor count, coverage, convention vs choice, saturation, credits", () => {
  assert.match(
    checkBoard(board({ competitors: ["alpha", "beta"] })).join("\n"),
    /3 to 5 competitors, found 2/,
  );
  const dir = board();
  writeFileSync(join(dir, "alpha", "3.png"), "png");
  assert.match(checkBoard(dir).join("\n"), /alpha claims 2 screens, alpha\/ holds 3 images/);
  const md = (from, to) => readFileSync(join(board(), "patterns.md"), "utf8").replace(from, to);
  const withMd = (text) => {
    const d = board();
    writeFileSync(join(d, "patterns.md"), text);
    return checkBoard(d).join("\n");
  };
  assert.match(withMd(md("[alpha, beta]", "[alpha]")), /more than half/);
  assert.match(
    withMd(md("Countdown on every card [alpha]", "Countdown [alpha, beta, gamma]")),
    /not all/,
  );
  assert.match(withMd(md("[alpha, beta]", "[alpha, zeta]")), /unknown zeta/);
  assert.match(
    withMd(md("Stopped after 6", "Stopped after 9")),
    /says 9 screens, the board holds 6/,
  );
  assert.match(
    withMd(md("## Common weaknesses", "## Weak spots")),
    /missing section "## Common weaknesses"/,
  );
  const d = board();
  writeFileSync(join(d, "CREDITS.md"), "- alpha\n- beta\n");
  assert.match(checkBoard(d).join("\n"), /does not name gamma/);
});

test("the board sections are the five the doctrine names, in order", () => {
  assert.deepEqual(BOARD_SECTIONS, [
    "Competitors",
    "Table stakes",
    "Edge features",
    "Common weaknesses",
    "Saturation",
  ]);
});

test("the doctrine's patterns.md template carries exactly the checked sections", () => {
  const doc = readFileSync(join(HERE, "..", "agent-extensions", "_competitor-study.md"), "utf8");
  const fence = /## patterns\.md template\s*\n+```markdown\n([\s\S]*?)\n```/.exec(doc);
  assert.ok(fence, "_competitor-study.md has a patterns.md template fence");
  assert.deepEqual(Object.keys(parsePatternsMd(fence[1]).sections), [...BOARD_SECTIONS]);
});

test("CLI exits: 0 pass, 1 fail, 2 usage, 3 absent", () => {
  const root = project();
  const p = join(root, ".playdreams", "var", "jen", "ui-patterns", "shop.json");
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(good()));
  const quiet = { log: () => {} };
  assert.equal(main(["screen", p, "--root", root], quiet), 0);
  writeFileSync(p, JSON.stringify({ ...good(), exit: [] }));
  assert.equal(main(["screen", p, "--root", root], quiet), 1);
  assert.equal(main(["screen"], quiet), 2);
  assert.equal(main(["screen", join(root, "nope.json")], quiet), 3);
  assert.equal(main(["board", board()], quiet), 0);
  writeFileSync(p, JSON.stringify(good()));
  const vocab = join(root, "patterns.json");
  writeFileSync(
    vocab,
    JSON.stringify({ schema_version: 1, patterns: [{ id: "shop-offer-card" }] }),
  );
  assert.equal(main(["screen", p, "--root", root, "--vocabulary", vocab], quiet), 1);
  writeFileSync(vocab, "Unknown tool: gdk_list_ui_patterns");
  const said = [];
  assert.equal(
    main(["screen", p, "--root", root, "--vocabulary", vocab], { log: (l) => said.push(l) }),
    0,
  );
  assert.match(said.join("\n"), /carries none \(the server does not list this tool\)/);
  assert.equal(main(["screen", p, "--vocabulary", join(root, "none.json")], quiet), 3);
});
