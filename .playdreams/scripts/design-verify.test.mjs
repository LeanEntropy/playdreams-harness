import assert from "node:assert/strict";
import { test } from "node:test";
import {
  designLogNumbers,
  designVerdict,
  featurePillarRefs,
  gddSection,
  normalizePillars,
  parseFrontmatter,
  readDesignInputs,
} from "./design-verify.mjs";

// A GDD whose three required sections are all authored (non-placeholder).
const FILLED_GDD = [
  "## Core Gameplay",
  "### Game Pillars",
  "- Flow over friction",
  "### Core Gameplay Loop",
  "Dodge, grab, bank. Repeat every 30 seconds.",
  "### Win/Loss Conditions",
  "Bank 10 orbs to win; one hit loses.",
].join("\n");

const feat = (name, pillar) => ({ name, data: pillar ? { pillar } : {}, body: "" });

// ── shape-tolerant parsers ──

test("normalizePillars accepts array-of-strings", () => {
  const { list, shape } = normalizePillars(["Flow", "Clarity", "Tension"]);
  assert.equal(shape, "array");
  assert.deepEqual(
    list.map((p) => p.id),
    ["flow", "clarity", "tension"],
  );
});

test("normalizePillars accepts array-of-objects and the {pillars:[…]} wrapper", () => {
  assert.equal(normalizePillars([{ name: "Flow" }, { title: "Clarity" }]).list.length, 2);
  const w = normalizePillars({ pillars: ["A", "B", "C"] });
  assert.equal(w.shape, "wrapped");
  assert.equal(w.list.length, 3);
});

test("normalizePillars treats a plain object as a name->desc map, and null as absent", () => {
  assert.equal(normalizePillars({ Flow: "x", Clarity: "y" }).list.length, 2);
  assert.deepEqual(normalizePillars(null), { list: [], shape: "absent" });
});

test("parseFrontmatter reads scalars, inline arrays, and block lists", () => {
  const { data } = parseFrontmatter(
    "---\npillar: Flow\ntags: [a, b]\nrefs:\n  - one\n  - two\n---\nbody",
  );
  assert.equal(data.pillar, "Flow");
  assert.deepEqual(data.tags, ["a", "b"]);
  assert.deepEqual(data.refs, ["one", "two"]);
});

test("featurePillarRefs falls back to a body 'Pillar:' line when no frontmatter", () => {
  assert.deepEqual(featurePillarRefs({ data: {}, body: "**Pillar:** Flow, Tension" }), [
    "flow",
    "tension",
  ]);
});

test("gddSection distinguishes filled, placeholder, and missing", () => {
  assert.deepEqual(gddSection(FILLED_GDD, ["Core Gameplay Loop"]), { found: true, filled: true });
  const placeholder = "### Game Pillars\n_3-5 design pillars._\n### Next\n";
  assert.deepEqual(gddSection(placeholder, ["Game Pillars"]), { found: true, filled: false });
  assert.deepEqual(gddSection(FILLED_GDD, ["Nope"]), { found: false, filled: false });
});

test("designLogNumbers extracts numbered entries in several styles", () => {
  assert.deepEqual(designLogNumbers("## 1 foo\n### 2: bar\nADR-3) baz\nprose"), [1, 2, 3]);
});

// ── the verdict ──

test("no design claimed short-circuits to ok", () => {
  const v = designVerdict({ claimed: false });
  assert.equal(v.ok, true);
  assert.match(v.reason, /no design deliverable/i);
});

test("happy path: 3 pillars, traceable features, filled GDD => ok", () => {
  const v = designVerdict({
    pillars: ["Flow", "Clarity", "Tension"],
    features: [feat("dodge.md", "Flow"), feat("hud.md", "Clarity"), feat("boss.md", "Tension")],
    gddText: FILLED_GDD,
  });
  assert.equal(v.ok, true, JSON.stringify(v.gates));
  assert.deepEqual(v.failed, []);
});

test("pillar count out of range fails", () => {
  const tooFew = designVerdict({ pillars: ["A", "B"], gddText: FILLED_GDD });
  assert.equal(tooFew.ok, false);
  assert.ok(tooFew.failed.includes("pillar-count"));
  const tooMany = designVerdict({ pillars: ["A", "B", "C", "D", "E", "F"], gddText: FILLED_GDD });
  assert.ok(tooMany.failed.includes("pillar-count"));
});

test("an orphan feature fails traceability", () => {
  const v = designVerdict({
    pillars: ["Flow", "Clarity", "Tension"],
    features: [feat("dodge.md", "Flow"), feat("mystery.md", null)],
    gddText: FILLED_GDD,
  });
  assert.equal(v.ok, false);
  assert.ok(v.failed.includes("feature-traceability"));
  assert.match(v.gates.find((g) => g.id === "feature-traceability").evidence, /mystery\.md/);
});

test("a pillar with no feature fails coverage", () => {
  const v = designVerdict({
    pillars: ["Flow", "Clarity", "Tension"],
    features: [feat("dodge.md", "Flow"), feat("hud.md", "Clarity")],
    gddText: FILLED_GDD,
  });
  assert.ok(v.failed.includes("pillar-coverage"));
  assert.match(v.gates.find((g) => g.id === "pillar-coverage").evidence, /Tension/);
});

test("a placeholder core-loop section fails gdd-complete", () => {
  const gdd =
    "### Game Pillars\n- Flow\n### Core Gameplay Loop\n_What does the player do?_\n### Win/Loss Conditions\nBank 10.\n";
  const v = designVerdict({ pillars: ["Flow", "Clarity", "Tension"], gddText: gdd });
  assert.ok(v.failed.includes("gdd-complete"));
  assert.match(v.gates.find((g) => g.id === "gdd-complete").evidence, /Core Gameplay Loop/);
});

test("scope budget is enforced when configured and skipped otherwise", () => {
  const features = [feat("a.md", "Flow"), feat("b.md", "Clarity"), feat("c.md", "Tension")];
  const over = designVerdict({
    pillars: ["Flow", "Clarity", "Tension"],
    features,
    gddText: FILLED_GDD,
    scopeState: { scope: { featureBudget: 2 } },
  });
  assert.ok(over.failed.includes("scope-budget"));
  const unset = designVerdict({
    pillars: ["Flow", "Clarity", "Tension"],
    features,
    gddText: FILLED_GDD,
  });
  assert.equal(unset.gates.find((g) => g.id === "scope-budget").status, "skip");
});

test("backlog absence is a skip, not a failure", () => {
  const v = designVerdict({ pillars: ["Flow", "Clarity", "Tension"], gddText: FILLED_GDD });
  assert.equal(v.gates.find((g) => g.id === "backlog-present").status, "skip");
  assert.ok(!v.failed.includes("backlog-present"));
});

test("a duplicate design-log number fails (edited-in-place smell)", () => {
  const v = designVerdict({
    pillars: ["Flow", "Clarity", "Tension"],
    gddText: FILLED_GDD,
    designLogText: "## 1 a\n## 2 b\n## 2 c\n",
  });
  assert.ok(v.failed.includes("design-log-wellformed"));
});

test("readDesignInputs builds inputs from injected fs fns (no real disk)", () => {
  const files = {
    "docs/GDD.md": FILLED_GDD,
    ".playdreams/var/state/game-pillars.json": JSON.stringify(["Flow", "Clarity", "Tension"]),
  };
  const has = (p) => {
    const k = p.replaceAll("\\", "/");
    return k in files || k.endsWith("docs/features");
  };
  const inputs = readDesignInputs({
    root: ".",
    existsFn: (p) => has(p),
    readFileFn: (p) => files[p.replaceAll("\\", "/")] ?? "",
    readDirFn: () => [],
  });
  assert.equal(inputs.claimed, true);
  assert.deepEqual(inputs.pillars, ["Flow", "Clarity", "Tension"]);
  assert.match(inputs.gddText, /Core Gameplay Loop/);
  const v = designVerdict(inputs);
  assert.equal(v.gates.find((g) => g.id === "pillar-count").status, "pass");
});
