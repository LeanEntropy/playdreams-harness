// The projection with role-layer personas (agent base/role-layer plan 7.3 rule 5, U6): a persona that
// fails to compose is never written — its previous projection stays, the build reports it and
// --check fails — while every other file projects as usual. fsLike over the real tree; writes are
// captured in memory, nothing touches disk.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { build, buildInMemory } from "./projection-build.mjs";

const CAPS = ".playdreams/personas/capabilities.json";
const JEN = ".agents/skills/jen/role.md";

function overlayFs(over) {
  const writes = new Map();
  const norm = (p) => nodePath.relative(HARNESS_ROOT, p).replaceAll("\\", "/");
  return {
    writes,
    existsSync: (p) => (norm(p) in over ? over[norm(p)] !== null : nodeFs.existsSync(p)),
    readFileSync: (p, enc) => {
      if (writes.has(norm(p))) return writes.get(norm(p));
      if (norm(p) in over) return over[norm(p)];
      return nodeFs.readFileSync(p, enc);
    },
    readdirSync: (p) => nodeFs.readdirSync(p),
    statSync: (p) => nodeFs.statSync(p),
    mkdirSync: () => {},
    writeFileSync: (p, c) => writes.set(norm(p), String(c)),
  };
}

test("a corrupt capabilities.json: no agent is written, each persona is reported, the rest projects", () => {
  const fsLike = overlayFs({ [CAPS]: "{ corrupt" });
  const { written, stale, errors } = build({ fsLike, root: HARNESS_ROOT, engines: null });
  const agents = [...fsLike.writes.keys()].filter((p) =>
    /^\.agents\/skills\/[^/]+\/role\.md$/.test(p),
  );
  assert.deepEqual(agents, [], "no persona file written");
  assert.deepEqual(errors.map((e) => e.slice(0, e.indexOf(": "))).sort(), [
    ".agents/skills/civi/role.md",
    ".agents/skills/dani/role.md",
    ".agents/skills/jen/role.md",
  ]);
  assert.ok(errors.every((e) => e.includes("capabilities.json")));
  assert.ok(
    written.some(([, p]) => p === ".agents/skills/validate/SKILL.md"),
    "skills still project",
  );
  assert.deepEqual(
    stale.filter((p) => p.endsWith("/role.md")),
    [],
    "kept agents are not stale",
  );
});

test("a role body that drops a required base fragment is not projected; the rest builds", () => {
  const rel = ".playdreams/personas/civi/agent.md";
  const body = nodeFs.readFileSync(nodePath.join(HARNESS_ROOT, rel), "utf8");
  for (const name of ["memory", "insights"]) {
    assert.ok(body.includes(`{{> ${name}}}`));
    const fsLike = overlayFs({ [rel]: body.replace(`{{> ${name}}}`, "") });
    const { errors } = build({ fsLike, root: HARNESS_ROOT, engines: null });
    const agents = [...fsLike.writes.keys()].filter((p) =>
      /^\.agents\/skills\/[^/]+\/role\.md$/.test(p),
    );
    assert.deepEqual(agents.sort(), [".agents/skills/dani/role.md", ".agents/skills/jen/role.md"]);
    assert.equal(errors.length, 1);
    assert.match(
      errors[0],
      new RegExp(
        `^\\.agents/skills/civi/role\\.md: .*required fragment \\{\\{> ${name}\\}\\} is not included`,
      ),
    );
  }
});

test("buildInMemory expects a failed persona's previous projection (no drift), reporting it", () => {
  const errors = [];
  const expected = buildInMemory({
    fsLike: overlayFs({ [CAPS]: "{ corrupt", [JEN]: "her last version" }),
    root: HARNESS_ROOT,
    engines: null,
    errors,
  });
  assert.equal(expected.get(JEN), "her last version");
  assert.equal(errors.length, 3);
});

test("CLI: build and --check exit non-zero on a compose error and keep the agent file", () => {
  const root = makeTempDir("pd-proj-compose-");
  const copy = (rel) =>
    nodeFs.cpSync(nodePath.join(HARNESS_ROOT, rel), nodePath.join(root, rel), { recursive: true });
  for (const rel of [".playdreams/scripts", ".playdreams/hooks/lib", ".playdreams/personas"])
    copy(rel);
  const run = (...args) =>
    spawnSync(process.execPath, [".playdreams/scripts/projection-build.mjs", ...args], {
      cwd: root,
      env: spawnEnvForTests(),
      encoding: "utf8",
      windowsHide: true,
    });
  assert.equal(run().status, 0, "a healthy tree builds");
  const jen = nodePath.join(root, ".agents/skills/jen/role.md");
  const before = nodeFs.readFileSync(jen, "utf8");
  nodeFs.writeFileSync(nodePath.join(root, CAPS), "{ corrupt");
  const b = run();
  assert.equal(b.status, 1, b.stdout + b.stderr);
  assert.match(b.stderr, /NOT projected \(their last version stays\)/);
  assert.equal(nodeFs.readFileSync(jen, "utf8"), before);
  const c = run("--check");
  assert.equal(c.status, 1);
  assert.match(c.stderr, /compose-error: \.agents\/skills\/jen\/role\.md: .*capabilities\.json/);
});
