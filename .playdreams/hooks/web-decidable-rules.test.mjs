import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_ALLOWLIST,
  decide,
  dependencyFindings,
  disposeFindings,
  fileSizeFindings,
  HARNESS_ALLOWED_DEV_DEPS,
  perFrameAllocFindings,
  perFrameBodies,
  stripNonCode,
  wallClockFindings,
} from "./web-decidable-rules.mjs";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const write = (file_path, content) => ({ tool_name: "Write", tool_input: { file_path, content } });
const edit = (file_path, new_string) => ({
  tool_name: "Edit",
  tool_input: { file_path, new_string },
});
const code = (src) => stripNonCode(src);

test("stripNonCode blanks comments and string bodies but preserves line numbers", () => {
  const src = [
    'const a = "Date.now()";',
    "// Date.now()",
    "/* Date.now() */",
    "const b = Date.now();",
  ].join("\n");
  const out = stripNonCode(src);
  assert.equal(out.split("\n").length, 4);
  assert.equal(wallClockFindings("src/game/x.ts", out).length, 1);
  assert.equal(wallClockFindings("src/game/x.ts", out)[0].line, 4);
});

// ── wall-clock ──
test("wall-clock fires in src/game and src/systems, and nowhere else", () => {
  const src = code("const t = performance.now();");
  assert.equal(wallClockFindings("p/src/game/sim.ts", src).length, 1);
  assert.equal(wallClockFindings("p/src/systems/net.ts", src).length, 1);
  assert.equal(wallClockFindings("p/src/core/loop.ts", src).length, 0);
  assert.equal(wallClockFindings("p/src/render/hud.ts", src).length, 0);
  assert.equal(wallClockFindings("p/src/game/sim.ts", code("const t = Date.now();")).length, 1);
  assert.equal(wallClockFindings("p/src/game/sim.ts", code("const t = new Date();")).length, 1);
  assert.equal(
    wallClockFindings("p/src/game/sim.ts", code("const t = this.clock.now();")).length,
    0,
  );
});

test("the allowlist suppresses the whole content pass for a sanctioned file", () => {
  const payload = write("proto/src/systems/virtualStick.ts", "const t = performance.now();");
  assert.equal(decide(payload).block, false);
  assert.equal(decide(payload).warn, undefined);
  // Same content at a non-allowlisted path DOES warn — proving the suppression is the allowlist.
  assert.equal(
    decide(write("proto/src/systems/net.ts", "const t = performance.now();")).warn,
    true,
  );
  assert.ok(DEFAULT_ALLOWLIST.includes("src/core/loop.ts"));
});

// ── per-frame allocation ──
test("perFrameBodies brace-matches method, function and arrow-field forms", () => {
  const src = code(
    [
      "class G {",
      "  private update(dt: number): void { const a = 1; }",
      "  private readonly tick = (t: number): void => { const b = 2; };",
      "  helper(): void { const c = new Thing(); }",
      "}",
      "function render() { const d = 3; }",
    ].join("\n"),
  );
  assert.deepEqual(
    perFrameBodies(src)
      .map((b) => b.name)
      .sort(),
    ["render", "tick", "update"],
  );
});

test("allocations are found only INSIDE a per-frame body", () => {
  const src = code(
    [
      "class G {",
      "  build() { this.mesh = new Mesh(); }",
      "  update(dt) {",
      "    const v = new Vector3();",
      "    this.events.push({ type: 'x' });",
      "    const list = [1, 2];",
      "    this.pooled.set(1, 2, 3);",
      "  }",
      "}",
    ].join("\n"),
  );
  const f = perFrameAllocFindings("p/src/game/g.ts", src);
  assert.deepEqual(f.map((x) => x.kind).sort(), ["array-literal", "new", "object-literal"]);
  assert.ok(f.every((x) => x.fn === "update"));
  // `new Mesh()` in build() is construction-time, not per-frame — never reported.
  assert.equal(f.filter((x) => x.line === 2).length, 0);
});

test("per-frame alloc ignores an arrow body and a nested block that are not allocations", () => {
  const src = code(
    ["function update(dt) {", "  if (a) { b(); }", "  for (const x of y) { z(x); }", "}"].join(
      "\n",
    ),
  );
  assert.deepEqual(perFrameAllocFindings("p/src/game/g.ts", src), []);
});

// ── gpu-dispose ──
test("gpu-dispose fires only when a module creates GPU state and never mentions dispose", () => {
  const creating = "const g = new THREE.BoxGeometry(1,1,1);";
  assert.equal(disposeFindings("p/src/render/a.ts", code(creating)).length, 1);
  assert.equal(
    disposeFindings(
      "p/src/render/a.ts",
      code(`${creating}\nexport function dispose(){ g.dispose(); }`),
    ).length,
    0,
  );
  assert.equal(
    disposeFindings("p/src/render/a.ts", code("const m = new MeshStandardMaterial();")).length,
    1,
  );
  assert.equal(
    disposeFindings("p/src/render/a.ts", code("const s = new THREE.Scene();")).length,
    0,
  );
  assert.equal(disposeFindings("p/notsrc/a.ts", code(creating)).length, 0);
});

// ── harness dependency additions ──
test("a dep added to the HARNESS root package.json blocks; the real manifest passes", () => {
  const real = readFileSync(join(REPO_ROOT, "package.json"), "utf8");
  const p = join(REPO_ROOT, "package.json");
  assert.equal(decide(write(p, real)).block, false);
  const withDep = JSON.stringify({ ...JSON.parse(real), dependencies: { pngjs: "^7.0.0" } });
  const d = decide(write(p, withDep));
  assert.equal(d.block, true);
  assert.match(d.reason, /BLOCKED \(harness-deps\): "pngjs"/);
  // Identified by manifest name too, so a payload aimed at another checkout still blocks.
  assert.equal(decide(write("/elsewhere/package.json", withDep)).block, true);
});

test("a GAME's own root package.json is NEVER blocked — only the harness's is", () => {
  // In an installed project repoRoot() resolves to the GAME root, so the path test alone would
  // block a game taking any dependency at all. Identification is by manifest name.
  const gamePkg = JSON.stringify({ name: "my-game", dependencies: { phaser: "^4.0.0" } });
  assert.equal(decide(write("/some/game/package.json", gamePkg)).block, false);
  assert.deepEqual(dependencyFindings("/some/game/package.json", gamePkg), []);
  // Conversely, that same payload aimed at THIS clone's root DOES block: the on-disk manifest
  // there is the harness's, so the write is clobbering the harness manifest, not a game's.
  assert.equal(decide(write(join(REPO_ROOT, "package.json"), gamePkg)).block, true);
});

test("an Edit FRAGMENT against the harness root still blocks (the tiny-allowlist case)", () => {
  const d = decide(edit(join(REPO_ROOT, "package.json"), '"pngjs": "^7.0.0"'));
  assert.equal(d.block, true);
  // A fragment with no dependency-shaped pair is not a block.
  assert.equal(decide(edit(join(REPO_ROOT, "package.json"), '"private": true')).block, false);
  assert.deepEqual(HARNESS_ALLOWED_DEV_DEPS, ["@biomejs/biome"]);
});

test("a SHIPPED template warns only on what the write ADDS; a prototype is silent", () => {
  const tpl = ".playdreams/engines/web/templates/threejs-vite/package.json";
  const before = { name: "t", dependencies: { three: "^0.180.0" } };
  const after = JSON.stringify({
    ...before,
    dependencies: { ...before.dependencies, howler: "^2" },
  });
  assert.deepEqual(dependencyFindings(tpl, JSON.stringify(before), { existing: before }), []);
  const added = dependencyFindings(tpl, after, { existing: before });
  assert.equal(added.length, 1);
  assert.equal(added[0].name, "howler");
  assert.equal(added[0].level, "warn");
  // A prototype's own package.json is its own business — warning on it would be pure noise.
  assert.deepEqual(
    dependencyFindings("prototypes/x/package.json", after, { existing: before }),
    [],
  );
  // An unreadable on-disk manifest fails open rather than warning on everything.
  assert.deepEqual(
    dependencyFindings(tpl, after, {
      fsLike: {
        readFileSync: () => {
          throw new Error("ENOENT");
        },
      },
    }),
    [],
  );
});

// ── file size ──
test("file-size warns over the threshold on a full Write, and is silent on an Edit", () => {
  const long = Array.from({ length: 300 }, (_, i) => `const a${i} = ${i};`).join("\n");
  assert.equal(fileSizeFindings("p/src/game/g.ts", long, true, { fileLines: 250 })[0].lines, 300);
  assert.deepEqual(fileSizeFindings("p/src/game/g.ts", long, false, { fileLines: 250 }), []);
  assert.deepEqual(fileSizeFindings("p/notsrc/g.ts", long, true, { fileLines: 250 }), []);
  assert.deepEqual(fileSizeFindings("p/src/game/g.ts", "one\ntwo", true, { fileLines: 250 }), []);
  assert.equal(decide(edit("p/src/game/g.ts", long)).warn, undefined);
});

// ── the core contract ──
test("decide is a no-op on a non-web write and on an empty payload", () => {
  assert.deepEqual(decide({}), { block: false });
  assert.deepEqual(decide(write("docs/GDD.md", "# hi")), { block: false });
  assert.deepEqual(decide(write("p/src/game/g.ts", "")), { block: false });
});

test("a block wins over warnings, and every rule failing at once still yields one message", () => {
  const d = decide(write(join(REPO_ROOT, "package.json"), '{"dependencies":{"pngjs":"^7"}}'));
  assert.equal(d.block, true);
  assert.equal(typeof d.reason, "string");
});

test("a rule that throws fails open — the whole core never denies by accident", () => {
  // A pathological threshold object makes fileSizeFindings throw; the others still run and the
  // verdict is a warn, not a crash and not a block.
  const d = decide(write("p/src/game/g.ts", "const t = Date.now();"), { thresholds: null });
  assert.equal(d.block, false);
  assert.equal(d.warn, true);
  assert.match(d.reason, /wall-clock/);
});

test("the shipped templates' own hot files are clean under the default allowlist", () => {
  for (const rel of [
    ".playdreams/engines/web/templates/threejs-vite/src/core/loop.ts",
    ".playdreams/engines/web/templates/threejs-vite/src/game/Game.ts",
    ".playdreams/engines/web/templates/threejs-vite/src/render/scene.ts",
    ".playdreams/engines/web/templates/threejs-vite/src/systems/virtualStick.ts",
  ]) {
    const p = join(REPO_ROOT, rel);
    const d = decide(write(p, readFileSync(p, "utf8")));
    assert.equal(d.block, false, `${rel} must never block`);
    assert.equal(d.warn, undefined, `${rel} warned: ${d.reason}`);
  }
});
