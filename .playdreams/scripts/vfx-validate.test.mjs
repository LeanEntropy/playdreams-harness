import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { VFX_PLAN } from "./vfx-readiness.mjs";
import { VFX_SCHEMA, validateNode, validateVfxPlan, validateVfxPlanFile } from "./vfx-validate.mjs";

// Read the real schema FRESH per call: no test shares a mutable schema object, and the read
// happens at test time rather than at module-eval — hermetic under full-suite parallel load.
const loadSchema = () => JSON.parse(readFileSync(VFX_SCHEMA, "utf8"));

// A minimal-but-real valid plan (base moment + escalation tier + ambient + palette), built
// FRESH per test so a mutation in one case can never leak into another.
function makeValidPlan() {
  return {
    version: 1,
    engine: "godot",
    webSafe: true,
    palette: { tier1: "#59C778" },
    ambient: [{ id: "motes", kind: "particle", recipe: "vfx-manager", intensity: "subtle" }],
    moments: [
      {
        id: "element-removed",
        event: "element_removed",
        anchor: "event-position",
        effects: [{ kind: "code", recipe: "vfx-manager", call: "flash_white", intensity: "light" }],
        tiers: [
          {
            threshold: 3,
            label: "tier 1",
            intensity: "medium",
            color: "tier1",
            text: "Nice!",
            effects: [{ kind: "particle", recipe: "vfx-manager", intensity: 0.5 }],
          },
        ],
      },
    ],
  };
}

test("validateVfxPlan: a well-formed plan passes against the real schema", () => {
  const r = validateVfxPlan(makeValidPlan(), loadSchema());
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
});

test("validateVfxPlan: every engine of the harness is accepted, anything else is not", () => {
  const plan = makeValidPlan();
  for (const engine of ["godot", "unity", "web"]) {
    assert.deepEqual(validateVfxPlan({ ...plan, engine }, loadSchema()).errors, [], engine);
  }
  assert.equal(validateVfxPlan({ ...plan, engine: "flash" }, loadSchema()).ok, false);
});

test("validateVfxPlan: null plan -> not ok with a clear message", () => {
  const r = validateVfxPlan(null, loadSchema());
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /no vfx-plan/);
});

test("validateVfxPlan: a missing required field is reported with its path", () => {
  const broken = makeValidPlan();
  delete broken.moments[0].effects[0].recipe; // effect.recipe is required
  const r = validateVfxPlan(broken, loadSchema());
  assert.equal(r.ok, false);
  assert.ok(
    r.errors.some((e) => /recipe/.test(e)),
    `expected a recipe error, got: ${r.errors.join(" | ")}`,
  );
});

test("validateVfxPlan: a bad enum value is caught (kind)", () => {
  const broken = makeValidPlan();
  broken.moments[0].effects[0].kind = "explosion"; // not in the kind enum
  const r = validateVfxPlan(broken, loadSchema());
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /enum/.test(e)));
});

test("validateVfxPlan: additionalProperties:false rejects an unknown key", () => {
  const broken = makeValidPlan();
  broken.moments[0].bogus = true;
  const r = validateVfxPlan(broken, loadSchema());
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /unexpected property "bogus"/.test(e)));
});

test("validateVfxPlan: a bad palette hex fails the pattern", () => {
  const broken = makeValidPlan();
  broken.palette.tier1 = "not-a-hex";
  const r = validateVfxPlan(broken, loadSchema());
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /pattern/.test(e)));
});

test("validateNode: oneOf intensity accepts a scalar in range but rejects >1", () => {
  const schema = loadSchema();
  const intensity = schema.definitions.intensity;
  assert.deepEqual(validateNode(0.5, intensity, schema, "x"), []);
  assert.ok(validateNode(1.5, intensity, schema, "x").length > 0);
});

// --- file loader ---

test("validateVfxPlanFile: absent plan reports absent:true (not a hard failure)", () => {
  const root = makeTempDir("ph-vfxval-");
  try {
    const r = validateVfxPlanFile({ planPath: join(root, VFX_PLAN) });
    assert.equal(r.absent, true);
    assert.equal(r.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("validateVfxPlanFile: reads and validates a plan on disk", () => {
  const root = makeTempDir("ph-vfxval-");
  try {
    const p = join(root, VFX_PLAN);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(makeValidPlan()));
    const r = validateVfxPlanFile({ planPath: p });
    assert.equal(r.ok, true);
    assert.equal(r.absent, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Every bundled recipe id the Godot router routes a plan effect to must exist in the engineering
// MCP catalog (file + index entry) — a router pointing at a missing recipe is a dead end for the
// implementer. Bold-backticked ids in the "Plan kind -> bundled recipe" table are the pointers.
test("Godot VFX router: every routed recipe id resolves to a bundled recipe", () => {
  const pd = join(dirname(VFX_SCHEMA), "..");
  const router = readFileSync(
    join(pd, "engines/godot/agent-extensions/_godot-vfx-effects.md"),
    "utf8",
  );
  const section = router.split("## Plan `kind`")[1].split("\n## ")[0];
  const table = section
    .split("\n")
    .filter((l) => l.startsWith("|"))
    .join("\n");
  const ids = [...table.matchAll(/\*\*`([a-z0-9-]+)`\*\*/g)].map((m) => m[1]);
  assert.ok(ids.includes("motion-loop-catalog"), "router routes motion loops");
  const res = join(pd, "mcp-servers/godot-game-engineering/resources");
  const indexed = new Set(
    JSON.parse(readFileSync(join(res, "_index.json"), "utf8")).entries.map((e) => e.id),
  );
  for (const id of ids) {
    assert.ok(indexed.has(id), `${id} is in _index.json`);
    assert.doesNotThrow(
      () => readFileSync(join(res, "recipes", `${id}.json`)),
      `${id}.json exists`,
    );
  }
});

// Motion loops are discoverable at each moment an agent needs them: planning (skill), deciding
// (Jen's ethos) and implementing (each engine router / web engineering doc).
test("motion-loop doctrine is pointed to from planning and every engine's implementation doc", () => {
  const pd = join(dirname(VFX_SCHEMA), "..");
  for (const rel of [
    "skills/vfx-plan-generation/SKILL.md",
    "personas/jen/ART_ETHOS.md",
    "engines/godot/agent-extensions/_godot-vfx-effects.md",
    "engines/unity/agent-extensions/_unity-vfx-effects.md",
    "engines/web/agent-extensions/_phaser-engineering.md",
    "engines/web/agent-extensions/_threejs-engineering.md",
  ]) {
    assert.match(readFileSync(join(pd, rel), "utf8"), /_motion-loops\.md/, rel);
  }
});
