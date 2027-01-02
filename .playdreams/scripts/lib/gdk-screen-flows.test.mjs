// The pd-gdk screen-flow reader: the four tools' answers are read into one shape; a missing tool,
// screen_flows_not_authored and screen_flows_unavailable are "absent" (the rollout's normal case);
// other typed errors keep their code; a newer schema_version is refused; nothing throws.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  findFlowScreen,
  readReferenceScreens,
  readScreenFlows,
  readUiPatterns,
  seedPatternSpec,
} from "./gdk-screen-flows.mjs";
import { PD_GDK_ORIGIN } from "./pd-origins.mjs";

const URL = `${PD_GDK_ORIGIN}/screens/v/2026.12.20-1/casual/puzzle/match-3-1.webp`;

const FLOWS = {
  genre_id: "casual/puzzle/match-3",
  genre_name: "Match-3 Puzzle",
  schema_version: 1,
  content_version: "2026.12.20-1+abcd1234",
  summary: "Map, level, results.",
  flows: [
    {
      id: "level-play",
      kind: "core-loop",
      name: "Level play",
      screens: [
        {
          id: "level-map",
          name: "Level map",
          screen_type: "level-select",
          presentation: "page",
          entry: [{ from: "external:app-launch", trigger: "launch" }],
          exit: [{ to: "flow:shop", trigger: "tap the currency bar" }],
          states: [
            { id: "default", shows: "the next node pulses" },
            { id: "locked", shows: "padlocked nodes" },
            { id: "loading", shows: "map tiles stream in" },
          ],
          monetization_hook: { type: "soft-currency-sink", note: "boosters before a level" },
          patterns: ["currency-bar", "level-node-map"],
          pattern_not_pixels: "Keep the winding path; draw your own world.",
        },
      ],
    },
  ],
  not_applicable: [{ kind: "battle-pass", reason: "no seasons" }],
  patterns_used: [
    { id: "currency-bar", name: "Currency bar", category: "economy", summary: "…" },
    { id: "level-node-map", name: "Level node map", category: "progression", summary: "…" },
  ],
  reference_screens: [
    { url: URL, screen_type: "gameplay", flow: "core-loop", game: "G", developer: "D" },
  ],
  notice: "Patterns, not pixels.",
};

const mcp = (body, isError = false) => ({
  isError,
  content: [{ type: "text", text: JSON.stringify(body, null, 2) }],
});

test("no result, an unknown tool and the two rollout codes are absent", () => {
  assert.equal(readScreenFlows(null).status, "absent");
  assert.equal(readScreenFlows(undefined).status, "absent");
  assert.equal(readScreenFlows("Unknown tool: gdk_get_screen_flows").status, "absent");
  assert.equal(
    readScreenFlows(mcp({ error: "Unknown tool: get_screen_flows" }, true)).status,
    "absent",
  );
  for (const code of ["screen_flows_not_authored", "screen_flows_unavailable"]) {
    const r = readScreenFlows(mcp({ code, error: "prose that may change", hint: "…" }, true));
    assert.deepEqual(r, { status: "absent", reason: code });
  }
});

test("other typed errors keep their code; a newer schema_version is refused", () => {
  assert.deepEqual(
    readScreenFlows(mcp({ code: "genre_not_found", error: "Genre not found: x" }, true)),
    {
      status: "error",
      code: "genre_not_found",
      why: "Genre not found: x",
    },
  );
  const newer = readScreenFlows({ ...FLOWS, schema_version: 2 });
  assert.equal(newer.status, "unrecognized");
  assert.match(newer.why, /schema_version 2/);
});

test("a get_screen_flows answer reads the same as JSON text, an MCP result or an object", () => {
  for (const src of [FLOWS, JSON.stringify(FLOWS), mcp(FLOWS)]) {
    const r = readScreenFlows(src);
    assert.equal(r.status, "ok");
    assert.equal(r.genreId, "casual/puzzle/match-3");
    assert.equal(r.contentVersion, "2026.12.20-1+abcd1234");
    assert.deepEqual(
      r.flows.map((f) => [f.id, f.kind, f.screens.map((s) => s.id)]),
      [["level-play", "core-loop", ["level-map"]]],
    );
    assert.deepEqual(
      r.patternsUsed.map((p) => p.id),
      ["currency-bar", "level-node-map"],
    );
    assert.equal(r.referenceScreens[0].url, URL);
  }
  assert.equal(findFlowScreen(readScreenFlows(FLOWS), "level-map").flow.id, "level-play");
  assert.equal(findFlowScreen(readScreenFlows(FLOWS), "nope"), null);
});

test("malformed answers are unrecognized with a reason, never a throw", () => {
  for (const bad of [
    "{ not json",
    [1, 2],
    { genre_id: "x" },
    { genre_id: "x", flows: [{ id: "a" }] },
    { genre_id: "x", flows: [{ id: "a", kind: "shop", screens: [{}] }] },
    { content: [{ type: "image" }] },
  ]) {
    const r = readScreenFlows(bad);
    assert.equal(r.status, "unrecognized", JSON.stringify(bad));
    assert.ok(r.why.length > 0);
  }
});

test("list_reference_screens results and the ui-pattern answers", () => {
  const listed = readReferenceScreens({
    notice: "…",
    content_version: "v",
    total: 3,
    results: [
      {
        url: URL,
        path: "casual/puzzle/match-3-1.webp",
        genre_id: "casual/puzzle/match-3",
        game: "G",
        developer: "D",
        kind: "gameplay",
        variant: null,
        screen_type: "gameplay",
        flow: "core-loop",
        elements: ["goal-panel", 7],
      },
    ],
  });
  assert.equal(listed.status, "ok");
  assert.equal(listed.total, 3);
  assert.deepEqual(listed.screens[0].elements, ["goal-panel"]);
  assert.equal(readReferenceScreens({ results: [{ url: URL }] }).status, "unrecognized");
  assert.equal(readReferenceScreens("Unknown tool: gdk_list_reference_screens").status, "absent");

  const list = readUiPatterns({ schema_version: 1, total: 2, patterns: FLOWS.patterns_used });
  assert.deepEqual(list.ids, ["currency-bar", "level-node-map"]);
  assert.deepEqual(readUiPatterns(FLOWS).ids, ["currency-bar", "level-node-map"]);
  const retired = readUiPatterns({ id: "old-bar", name: "Old", deprecated_by: "currency-bar" });
  assert.deepEqual(retired.ids, []);
  assert.equal(retired.patterns[0].deprecated_by, "currency-bar");
});

test("a flow screen seeds a pattern spec that carries pd-gdk's half and leaves Jen's empty", () => {
  const { seed } = seedPatternSpec(readScreenFlows(FLOWS), "level-map");
  assert.equal(seed.screen, "level-map");
  assert.equal(seed.screen_type, "level-select");
  assert.equal(seed.presentation, "page");
  assert.deepEqual(seed.monetization_hook, {
    type: "soft-currency-sink",
    note: "boosters before a level",
  });
  assert.deepEqual(seed.patterns, ["currency-bar", "level-node-map"]);
  assert.deepEqual(seed.exit, [{ to: "flow:shop", trigger: "tap the currency bar" }]);
  assert.deepEqual(
    seed.states.map((s) => [s.id, s.need]),
    [
      ["default", "required"],
      ["locked", "required"],
      ["loading", "required"],
      ["empty", "n/a"],
      ["error", "n/a"],
    ],
  );
  assert.deepEqual([seed.layout, seed.hierarchy, seed.sources], ["", [], []]);
  assert.equal(seed.seeded_from.pattern_not_pixels, "Keep the winding path; draw your own world.");
  assert.match(seedPatternSpec(readScreenFlows(null), "level-map").why, /no screen flows/);
  assert.match(seedPatternSpec(readScreenFlows(FLOWS), "shop").why, /no screen "shop"/);
});
