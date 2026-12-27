import assert from "node:assert/strict";
import * as fsReal from "node:fs";
import * as nodePathReal from "node:path";
import { test } from "node:test";
import { writeBaseRecord } from "./lib/install-base.mjs";
import { hashOf } from "./lib/install-profile.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  build,
  ClaudeCodeTarget,
  canonicalToProjected,
  checkDrift,
  collectCanonicalSources,
  detectCollisions,
  detectStale,
  injectModel,
  prependMarker,
  prune,
  pruneStale,
  ROLE_MODEL_DEFAULTS,
  readModels,
  resolveProjectionEngines,
  writeFileAtomic,
} from "./projection-build.mjs";

test("canonicalToProjected maps skills/contexts/personas/engine-overlays", () => {
  assert.equal(
    canonicalToProjected(".playdreams/skills/validate/SKILL.md"),
    ".claude/skills/validate/SKILL.md",
  );
  assert.equal(canonicalToProjected(".playdreams/contexts/dev.md"), ".claude/contexts/dev.md");
  assert.equal(
    canonicalToProjected(".playdreams/personas/civi/agent.md"),
    ".claude/agents/civi.md",
  );
  assert.equal(
    canonicalToProjected(".playdreams/engines/godot/skills/foo/SKILL.md"),
    ".claude/skills/foo/SKILL.md",
  );
  assert.equal(
    canonicalToProjected(".playdreams/engines/godot/contexts/bar.md"),
    ".claude/contexts/bar.md",
  );
  assert.equal(canonicalToProjected(".playdreams/scripts/x.mjs"), null);
});

test("prependMarker keeps frontmatter on line 1 and puts the marker after it", () => {
  // Claude Code only registers an agent/skill when '---' is the very first line.
  const out = prependMarker("---\nname: x\n---\nbody\n", ".playdreams/skills/x/SKILL.md");
  assert.equal(out.split("\n")[0], "---", "frontmatter must open on line 1");
  assert.match(
    out,
    /^---\nname: x\n---\n<!-- GENERATED from \.playdreams\/skills\/x\/SKILL\.md/,
    "marker sits right after the closing ---",
  );
  assert.ok(out.includes("body"), "body preserved");
});

test("prependMarker prepends the marker for content WITHOUT frontmatter", () => {
  const out = prependMarker("just a context doc\n", ".playdreams/contexts/x.md");
  assert.match(out.split("\n")[0], /^<!-- GENERATED from \.playdreams\/contexts\/x\.md/);
  assert.ok(out.includes("just a context doc"));
});

test("a generated persona agent keeps '---' on line 1 (Claude Code can register it)", () => {
  // Regression guard: injectModel + marker must NOT push frontmatter off line 1,
  // or Task(subagent_type=...) fails with 'agent not found'.
  const persona =
    "---\nname: civi\ndescription: d\ntools: Read\nrole: game-designer\n---\n\n# Civi\n";
  const out = ClaudeCodeTarget.transform(persona, ".playdreams/personas/civi/agent.md", {
    "game-designer": "opus",
  });
  assert.equal(out.split(/\r?\n/)[0], "---", "agent frontmatter must open on line 1");
  assert.match(out, /\nmodel: opus\n/, "role -> model injected");
  assert.ok(!/^<!--/.test(out), "marker must not precede the frontmatter");
});

test("injectModel: drops role:, sets model from models[role]", () => {
  const src = "---\nname: civi\ndescription: d\ntools: Read\nrole: game-designer\n---\nbody\n";
  const out = injectModel(src, { "game-designer": "opus" });
  assert.match(out, /^---[\s\S]*\nmodel: opus\n[\s\S]*---/);
  assert.ok(!/\nrole:/.test(out), "role: should be removed from the projected agent");
  assert.ok(out.endsWith("body\n"));
});

test("injectModel: inherit role omits the model line", () => {
  const src = "---\nname: o\nrole: orchestrator\n---\nb\n";
  const out = injectModel(src, { orchestrator: "inherit" });
  assert.ok(!/\nmodel:/.test(out), "inherit -> no model line");
});

test("injectModel: unknown role throws (mapping must be explicit)", () => {
  const src = "---\nname: z\nrole: mystery\n---\nb\n";
  assert.throws(() => injectModel(src, { "game-designer": "opus" }));
});

// --- ROLE_MODEL_DEFAULTS (D1 — a new persona role resolves without a config edit) ---

test("readModels merges ROLE_MODEL_DEFAULTS so a new role resolves without config", () => {
  const mk = (models) => ({
    existsSync: () => true,
    readFileSync: () => JSON.stringify({ models }),
  });
  const merged = readModels(mk({ "game-designer": "opus" }), ".");
  assert.equal(merged["growth-lead"], "opus", "growth-lead default rides the shipped code");
  assert.equal(merged["game-designer"], "opus", "existing config roles are preserved");
});

test("readModels: project config overrides a ROLE_MODEL_DEFAULTS entry (project wins)", () => {
  const mk = (models) => ({
    existsSync: () => true,
    readFileSync: () => JSON.stringify({ models }),
  });
  assert.equal(readModels(mk({ "growth-lead": "haiku" }), ".")["growth-lead"], "haiku");
});

test("readModels: a missing config still yields the role defaults", () => {
  const merged = readModels({ existsSync: () => false }, ".");
  assert.equal(merged["growth-lead"], "opus");
});

test("injectModel: an unknown role still throws even against the merged defaults map", () => {
  const src = "---\nname: z\nrole: flarble\n---\nb\n";
  assert.throws(() => injectModel(src, { ...ROLE_MODEL_DEFAULTS }), /unknown role/);
});

test("build: a dani persona (role growth-lead) projects model:opus with NO config entry", () => {
  const { mkdirSync, writeFileSync, readFileSync, rmSync } = fsReal;
  const tmp = makeTempDir("proj-growth-role-");
  try {
    const W = (rel, content) => {
      const abs = nodePathReal.join(tmp, rel);
      mkdirSync(nodePathReal.dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    };
    // config WITHOUT growth-lead — ROLE_MODEL_DEFAULTS must supply it (trap #2)
    W(
      ".playdreams/config.json",
      JSON.stringify({ engine: "godot", models: { "game-designer": "opus" } }),
    );
    W(".playdreams/personas/dani/agent.md", "---\nname: dani\nrole: growth-lead\n---\n\n# Dani\n");
    const { written } = build({ root: tmp });
    const agent = readFileSync(nodePathReal.join(tmp, ".claude/agents/dani.md"), "utf8");
    assert.match(agent, /\nmodel: opus\n/, "growth-lead resolved to opus via the default");
    assert.ok(!/\nrole:/.test(agent), "role: dropped from the projected agent");
    assert.equal(agent.split(/\r?\n/)[0], "---", "frontmatter still opens on line 1");
    assert.ok(
      written.some(([, p]) => p === ".claude/agents/dani.md"),
      "dani agent projected",
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("detectCollisions: distinct names produce [canonical, projected] pairs", () => {
  const pairs = detectCollisions([
    ".playdreams/skills/validate/SKILL.md",
    ".playdreams/contexts/dev.md",
    ".playdreams/personas/civi/agent.md",
    ".playdreams/engines/godot/skills/godot-ui/SKILL.md",
  ]);
  assert.deepEqual(pairs, [
    [".playdreams/skills/validate/SKILL.md", ".claude/skills/validate/SKILL.md"],
    [".playdreams/contexts/dev.md", ".claude/contexts/dev.md"],
    [".playdreams/personas/civi/agent.md", ".claude/agents/civi.md"],
    [".playdreams/engines/godot/skills/godot-ui/SKILL.md", ".claude/skills/godot-ui/SKILL.md"],
  ]);
});

test("detectCollisions: cross-engine skill + engine-overlay skill of same name THROWS", () => {
  // Both map to .claude/skills/foo/SKILL.md
  assert.throws(
    () =>
      detectCollisions([
        ".playdreams/skills/foo/SKILL.md",
        ".playdreams/engines/godot/skills/foo/SKILL.md",
      ]),
    /\.claude\/skills\/foo\/SKILL\.md/,
  );
});

test("detectStale protects unmanaged skills and local settings", () => {
  const paths = [".claude/skills/mine/SKILL.md", ".claude/settings.local.json"];
  assert.deepEqual(detectStale(paths, [], { isGenerated: () => false }), []);
  assert.deepEqual(detectStale(paths, []), []);
});

test("detectStale: flags orphan, never flags settings.json or commands/**", () => {
  const existing = [
    ".claude/skills/validate/SKILL.md",
    ".claude/skills/orphan/SKILL.md",
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".claude/commands/new-game.md",
  ];
  const expected = [".claude/skills/validate/SKILL.md"];
  const stale = detectStale(existing, expected, { isGenerated: () => true });
  assert.deepEqual(stale, [".claude/skills/orphan/SKILL.md"]);
});

test("detectStale: normalizes backslashes before comparing", () => {
  const existing = [".claude\\skills\\orphan\\SKILL.md", ".claude\\skills\\keep\\SKILL.md"];
  const expected = [".claude/skills/keep/SKILL.md"];
  const stale = detectStale(existing, expected, { isGenerated: () => true });
  assert.deepEqual(stale, [".claude/skills/orphan/SKILL.md"]);
});

test("build and checkDrift recognize projector headers and recorded orphans only", () => {
  const root = makeTempDir("projection-ownership-");
  const put = (rel, body) => {
    const path = nodePathReal.join(root, rel);
    fsReal.mkdirSync(nodePathReal.dirname(path), { recursive: true });
    fsReal.writeFileSync(path, body);
  };
  const header = prependMarker("body", ".playdreams/contexts/old.md");
  put(".claude/contexts/old.md", header);
  put(".claude/contexts/mine.md", `My notes\n${header}`);
  put(".claude/contexts/other.md", "<!-- GENERATED from some other tool -->\n");
  put(
    ".claude/agents/old.md",
    prependMarker("---\r\nname: old\r\n---\r\nbody", ".playdreams/personas/old/agent.md"),
  );
  const legacy = ".claude/skills/legacy/SKILL.md";
  put(legacy, "old projection");
  const edited = ".claude/agents/custom.md";
  put(edited, "personal replacement");
  writeBaseRecord(root, { files: { [legacy]: hashOf("old projection"), [edited]: hashOf("old") } });
  const expected = [".claude/agents/old.md", ".claude/contexts/old.md", legacy];
  assert.deepEqual(build({ root }).stale.sort(), expected);
  assert.deepEqual(
    checkDrift(root).sort(),
    expected.map((p) => `stale: ${p}`),
  );
});

test("a .harness-new sidecar is never projected; --prune removes a stray copy, never a user's file", () => {
  const root = makeTempDir("projection-sidecar-");
  const put = (rel, body) => {
    const path = nodePathReal.join(root, rel);
    fsReal.mkdirSync(nodePathReal.dirname(path), { recursive: true });
    fsReal.writeFileSync(path, body);
  };
  const has = (rel) => fsReal.existsSync(nodePathReal.join(root, rel));
  const canonical = ".playdreams/skills/plan/SKILL.md";
  const sidecar = `${canonical}.harness-new`;
  const stray = ".claude/skills/plan/SKILL.md.harness-new";
  put(canonical, "mine\n");
  put(sidecar, "stock\n");
  assert.deepEqual(collectCanonicalSources(fsReal, root), [canonical]);
  build({ root });
  assert.ok(!has(stray), "the sidecar is not copied");
  put(stray, prependMarker("stock\n", sidecar));
  // The user's own: an unmarked note, an unmarked sidecar, and a copied skill that kept its header.
  const note = ".claude/skills/plan/notes.md";
  const unmarked = ".claude/skills/mine/SKILL.md.harness-new";
  const copied = ".claude/skills/my-plan/SKILL.md";
  put(note, "my notes\n");
  put(unmarked, "mine\n");
  put(copied, prependMarker("my variant\n", canonical));
  prune(root);
  assert.ok(!has(stray), "the stray copy is pruned");
  for (const rel of [note, unmarked, copied]) assert.ok(has(rel), `kept: ${rel}`);
  assert.ok(has(sidecar), "the canonical sidecar stays for the user to merge");
  assert.deepEqual(checkDrift(root), []);
});

test("a linked projection tree cannot make an external orphan stale", () => {
  const root = makeTempDir("linked-projection-");
  const other = makeTempDir("linked-agents-");
  fsReal.writeFileSync(
    nodePathReal.join(other, "agent.md"),
    prependMarker("old", ".playdreams/personas/agent/agent.md"),
  );
  fsReal.mkdirSync(nodePathReal.join(root, ".claude"));
  fsReal.symlinkSync(other, nodePathReal.join(root, ".claude/agents"), "junction");
  assert.deepEqual(build({ root }).stale, []);
});

test("collectCanonicalSources walks skills/contexts/personas/engine overlays, skips missing dirs", () => {
  // Minimal fake fs: a tree keyed by normalized path.
  // dirs -> array of entry names; files -> string content (presence only).
  const dirs = {
    ".playdreams/skills": ["validate", "brainstorm"],
    ".playdreams/skills/validate": ["SKILL.md"],
    ".playdreams/skills/brainstorm": ["SKILL.md", "reference.md"],
    ".playdreams/contexts": ["dev.md", "review.md"],
    ".playdreams/personas": ["civi", "jen"],
    ".playdreams/personas/civi": ["agent.md"],
    ".playdreams/personas/jen": ["agent.md", "notes.md"],
    ".playdreams/engines": ["godot"],
    ".playdreams/engines/godot/skills": ["godot-ui"],
    ".playdreams/engines/godot/skills/godot-ui": ["SKILL.md"],
    // No engines/godot/contexts dir -> must be skipped gracefully.
  };
  const fileNames = new Set([
    "SKILL.md",
    "reference.md",
    "dev.md",
    "review.md",
    "agent.md",
    "notes.md",
  ]);
  const norm = (p) => p.replaceAll("\\", "/").replace(/\/+$/, "");
  const fsLike = {
    existsSync: (p) => {
      const n = norm(p);
      return n in dirs || fileNames.has(n.split("/").pop());
    },
    readdirSync: (p) => dirs[norm(p)] ?? [],
    statSync: (p) => {
      const n = norm(p);
      const isDir = n in dirs;
      return { isDirectory: () => isDir, isFile: () => !isDir };
    },
  };

  const sources = collectCanonicalSources(fsLike, ".").sort();
  assert.deepEqual(sources, [
    ".playdreams/contexts/dev.md",
    ".playdreams/contexts/review.md",
    ".playdreams/engines/godot/skills/godot-ui/SKILL.md",
    ".playdreams/personas/civi/agent.md",
    ".playdreams/personas/jen/agent.md",
    ".playdreams/skills/brainstorm/SKILL.md",
    ".playdreams/skills/brainstorm/reference.md",
    ".playdreams/skills/validate/SKILL.md",
  ]);
});

test("collectCanonicalSources returns empty on a tree with no canonical dirs", () => {
  const fsLike = {
    existsSync: () => false,
    readdirSync: () => [],
    statSync: () => ({ isDirectory: () => false, isFile: () => false }),
  };
  assert.deepEqual(collectCanonicalSources(fsLike, "."), []);
});

// --- engine-filtered projection (A1) -----------------------------------------

test("collectCanonicalSources: engines filter restricts the overlay walk (cross-engine always projects)", () => {
  const dirs = {
    ".playdreams/skills": ["cross"],
    ".playdreams/skills/cross": ["SKILL.md"],
    ".playdreams/engines": ["godot", "unity", "web"],
    ".playdreams/engines/godot/skills": ["gskill"],
    ".playdreams/engines/godot/skills/gskill": ["SKILL.md"],
    ".playdreams/engines/unity/skills": ["uskill"],
    ".playdreams/engines/unity/skills/uskill": ["SKILL.md"],
    ".playdreams/engines/web/skills": ["wskill"],
    ".playdreams/engines/web/skills/wskill": ["SKILL.md"],
  };
  const norm = (p) => p.replaceAll("\\", "/").replace(/\/+$/, "");
  const fsLike = {
    existsSync: (p) => norm(p) in dirs || norm(p).endsWith("SKILL.md"),
    readdirSync: (p) => dirs[norm(p)] ?? [],
    statSync: (p) => ({ isDirectory: () => norm(p) in dirs, isFile: () => !(norm(p) in dirs) }),
  };
  const godotOnly = collectCanonicalSources(fsLike, ".", { engines: ["godot"] }).sort();
  assert.deepEqual(godotOnly, [
    ".playdreams/engines/godot/skills/gskill/SKILL.md",
    ".playdreams/skills/cross/SKILL.md",
  ]);
  const all = collectCanonicalSources(fsLike, ".", { engines: null });
  assert.equal(all.length, 4, "null = every engine overlay projects");
});

test("resolveProjectionEngines: config engine filters; harness-dev/allEngines/no-config = all", () => {
  const mk = (files) => ({
    existsSync: (p) => p.replaceAll("\\", "/") in files,
    readFileSync: (p) => {
      const f = files[p.replaceAll("\\", "/")];
      if (f === undefined) throw new Error("ENOENT");
      return f;
    },
  });
  // configured project -> that engine only
  const proj = mk({ ".playdreams/config.json": JSON.stringify({ engine: "unity" }) });
  assert.deepEqual(resolveProjectionEngines(proj, "."), ["unity"]);
  // --all-engines wins
  assert.equal(resolveProjectionEngines(proj, ".", { allEngines: true }), null);
  // harness dev repo (harness-dev/ present) -> all engines
  const dev = mk({
    "harness-dev": "",
    ".playdreams/config.json": JSON.stringify({ engine: "godot" }),
  });
  assert.equal(resolveProjectionEngines(dev, "."), null);
  // no config / no engine -> all (never silently hide skills)
  assert.equal(resolveProjectionEngines(mk({}), "."), null);
  const noEngine = mk({ ".playdreams/config.json": JSON.stringify({}) });
  assert.equal(resolveProjectionEngines(noEngine, "."), null);
});

test("build: a godot-configured project projects godot+cross skills only and flags the other engines' leftovers stale", () => {
  const { mkdirSync, writeFileSync, existsSync, rmSync } = fsReal;
  const tmp = makeTempDir("proj-engine-filter-");
  try {
    const W = (rel, content) => {
      const abs = nodePathReal.join(tmp, rel);
      mkdirSync(nodePathReal.dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    };
    W(".playdreams/config.json", JSON.stringify({ engine: "godot", models: {} }));
    W(".playdreams/skills/cross/SKILL.md", "---\nname: cross\n---\ncross skill\n");
    W(".playdreams/engines/godot/skills/boot-smoke/SKILL.md", "---\nname: boot-smoke\n---\ng\n");
    W(".playdreams/engines/unity/skills/unity-validate/SKILL.md", "---\nname: uv\n---\nu\n");
    // pre-filter install left the unity skill projected in this godot project
    W(
      ".claude/skills/unity-validate/SKILL.md",
      prependMarker("stale\n", ".playdreams/engines/unity/skills/unity-validate/SKILL.md"),
    );

    const { written, stale } = build({ root: tmp });
    const projected = written.map(([, p]) => p).sort();
    assert.deepEqual(projected, [
      ".claude/skills/boot-smoke/SKILL.md",
      ".claude/skills/cross/SKILL.md",
    ]);
    assert.ok(
      existsSync(nodePathReal.join(tmp, ".claude/skills/boot-smoke/SKILL.md")),
      "godot skill projected on disk",
    );
    assert.deepEqual(stale, [".claude/skills/unity-validate/SKILL.md"]);

    // engines:null (--all-engines) still projects everything, nothing stale
    const all = build({ root: tmp, engines: null });
    assert.equal(all.written.length, 3);
    assert.deepEqual(all.stale, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ATOMIC WRITES. checkDrift() reads the projected files with readFileSync while build() writes
// them; a reprojection overlapping turn-end could be sampled mid-write and reported as a phantom
// `differs:` — a false Stop block. Every projected file is now written to a sibling temp file and
// renamed into place, which is atomic within a directory (and replaces the target on Windows).
test("writeFileAtomic never exposes a partial file, replaces an existing one, and leaves no temp", () => {
  const tmp = makeTempDir("pb-atomic-");
  try {
    const target = nodePathReal.join(tmp, "out.md");
    assert.equal(writeFileAtomic(fsReal, target, "first"), "atomic");
    assert.equal(fsReal.readFileSync(target, "utf8"), "first");
    // rename-over-existing must work (Windows included — Node maps it to MOVEFILE_REPLACE_EXISTING)
    assert.equal(writeFileAtomic(fsReal, target, "second"), "atomic");
    assert.equal(fsReal.readFileSync(target, "utf8"), "second");
    assert.deepEqual(fsReal.readdirSync(tmp), ["out.md"], "no temp file left behind");

    // A reader only ever sees the OLD or the NEW bytes: the target is never opened for writing.
    const seen = [];
    const spy = {
      ...fsReal,
      writeFileSync: (p, c) => {
        seen.push(p);
        fsReal.writeFileSync(p, c);
      },
    };
    writeFileAtomic(spy, target, "third");
    assert.equal(seen.length, 1);
    assert.notEqual(seen[0], target, "the write goes to the temp path, never the live file");
    assert.equal(nodePathReal.dirname(seen[0]), tmp, "the temp is a SIBLING (same-volume rename)");
  } finally {
    fsReal.rmSync(tmp, { recursive: true, force: true });
  }
});

test("writeFileAtomic falls back to a direct write for an fs without renameSync, and on a refused rename", () => {
  const written = new Map();
  const fake = { writeFileSync: (p, c) => written.set(p, c) };
  assert.equal(writeFileAtomic(fake, "/x/out.md", "body"), "direct");
  assert.equal(written.get("/x/out.md"), "body");

  const removed = [];
  const refusing = {
    writeFileSync: (p, c) => written.set(p, c),
    renameSync: () => {
      throw new Error("EPERM");
    },
    rmSync: (p) => removed.push(p),
  };
  assert.equal(writeFileAtomic(refusing, "/x/out2.md", "body2"), "direct");
  assert.equal(written.get("/x/out2.md"), "body2", "a locked rename must not fail the build");
  assert.equal(removed.length, 1, "the orphaned temp is cleaned up");
});

test("a stranded atomic-write temp file is not reported as stale drift", () => {
  const stale = detectStale(
    [
      ".claude/skills/foo/SKILL.md",
      ".claude/skills/foo/.SKILL.md.tmp-1234-ab12cd",
      ".claude/agents/ghost.md",
    ],
    [".claude/skills/foo/SKILL.md"],
    { isGenerated: () => true },
  );
  assert.deepEqual(stale, [".claude/agents/ghost.md"], "temp artifacts must never block a turn");
});

test("a project skill projects to .claude/skills", () => {
  assert.equal(
    canonicalToProjected(".playdreams/project-skills/local-hex/SKILL.md"),
    ".claude/skills/local-hex/SKILL.md",
  );
});

test("build writes a project skill and checkDrift flags an invalid one", () => {
  const root = makeTempDir("pd-ps-build-");
  const p = nodePathReal.join(root, ".playdreams/project-skills/local-hex/SKILL.md");
  fsReal.mkdirSync(nodePathReal.dirname(p), { recursive: true });
  fsReal.writeFileSync(p, "---\nname: local-hex\ndescription: Use when x.\n---\nBody.\n");
  build({ root, models: {} });
  assert.ok(fsReal.existsSync(nodePathReal.join(root, ".claude/skills/local-hex/SKILL.md")));
  fsReal.writeFileSync(p, "---\nname: local-hex\ndescription: none\n---\nBody.\n");
  assert.ok(checkDrift(root).some((d) => d.startsWith("invalid project skill:")));
});

test("pruneStale: removes a stale file and its emptied dir, never the root or a non-empty dir", () => {
  const { mkdirSync, writeFileSync, existsSync, rmSync } = fsReal;
  const tmp = makeTempDir("proj-prune-");
  try {
    const W = (rel) => {
      const abs = nodePathReal.join(tmp, rel);
      mkdirSync(nodePathReal.dirname(abs), { recursive: true });
      writeFileSync(abs, "x");
    };
    W(".claude/skills/old/SKILL.md");
    W(".claude/skills/old/nested/deep/ref.md");
    W(".claude/skills/half/SKILL.md");
    W(".claude/skills/half/keep.md");
    W(".claude/agents/gone.md");
    W(".claude/commands/x/cmd.md");
    const stale = [
      ".claude/skills/old/SKILL.md",
      ".claude/skills/old/nested/deep/ref.md",
      ".claude/skills/half/SKILL.md",
      ".claude/agents/gone.md",
      ".claude/commands/x/cmd.md",
    ];
    const { pruned, removedDirs } = pruneStale({ fsLike: fsReal, root: tmp, stale });
    const has = (rel) => existsSync(nodePathReal.join(tmp, rel));
    assert.deepEqual(pruned, stale);
    assert.ok(!has(".claude/skills/old"), "emptied skill dir removed");
    assert.ok(has(".claude/skills"), "skills root kept");
    assert.ok(has(".claude/agents"), "agents root kept even when emptied");
    assert.ok(has(".claude/skills/half/keep.md"), "dir with a remaining file stays");
    assert.ok(!has(".claude/skills/half/SKILL.md"));
    assert.ok(has(".claude/commands/x"), "no dir walk outside the three roots");
    assert.deepEqual(removedDirs.sort(), [
      ".claude/skills/old",
      ".claude/skills/old/nested",
      ".claude/skills/old/nested/deep",
    ]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
