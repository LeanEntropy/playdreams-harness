// The engine-track composition: the pure helpers, and an UPDATE of an existing web project, which
// must REMOVE the gate hooks an older install wired (not re-add them through settings-hooks-merge).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { applyTrack } from "./engine-track.mjs";
import { SOURCE } from "./engine-track-fixture.mjs";
import { install } from "./install-into.mjs";
import {
  filterTrackSources,
  readTrack,
  slimClaudeMd,
  TRACK_CLAUDE_MARKER,
  trackShipsCommand,
  trackSource,
} from "./lib/engine-track.mjs";
import { detectInstalledVersion } from "./lib/engine-version-detect.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { composeMcp } from "./mcp-build.mjs";
import { hookFileOf, mergeHookEntries } from "./settings-hooks-merge.mjs";

const tmps = [];
const tmp = (tag) => {
  const d = makeTempDir(`engine-track-${tag}-`);
  tmps.push(d);
  return d;
};
after(() => {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true });
});
const put = (root, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const real = (rel) => fs.readFileSync(path.join(SOURCE, rel), "utf8");

test("composeMcp: a fragment's `base` list keeps only those base servers; none = all", () => {
  const base = { mcpServers: { a: { x: 1 }, b: { x: 2 }, c: { x: 3 } } };
  assert.deepEqual(Object.keys(composeMcp(base, { mcpServers: {} }).mcpServers), ["a", "b", "c"]);
  const web = composeMcp(base, { base: ["c", "a"], mcpServers: { d: {} } });
  assert.deepEqual(Object.keys(web.mcpServers), ["a", "c", "d"]);
  assert.equal("base" in web, false);
});

test("trackSource: the real web .mcp.json is the unified layout (the only one)", () => {
  const track = readTrack(fs, SOURCE, "web");
  const keys = Object.keys(
    JSON.parse(trackSource(fs, SOURCE, "web", track, ".mcp.json")).mcpServers,
  );
  assert.deepEqual(keys, ["context7", "playdreams"]);
});

test("readTrack: only web ships a track; godot and unity have none", () => {
  assert.ok(readTrack(fs, SOURCE, "web"));
  assert.equal(readTrack(fs, SOURCE, "godot"), null);
  assert.equal(readTrack(fs, SOURCE, "unity"), null);
  assert.equal(readTrack(fs, SOURCE, "../web"), null);
});

test("trackShipsCommand: only listed commands on a track; everything without one", () => {
  const t = { commands: ["civi.md"] };
  assert.equal(trackShipsCommand(t, ".claude/commands/civi.md"), true);
  assert.equal(trackShipsCommand(t, ".claude/commands/new-game.md"), false);
  assert.equal(trackShipsCommand(t, ".claude/settings.json"), true);
  assert.equal(trackShipsCommand(null, ".claude/commands/new-game.md"), true);
});

test("filterTrackSources: track lists win, an engine persona overlay replaces the shared one", () => {
  const src = [
    ".playdreams/skills/brainstorm/SKILL.md",
    ".playdreams/skills/gds-gdd/SKILL.md",
    ".playdreams/engines/web/skills/web-smoke/SKILL.md",
    ".playdreams/contexts/dev.md",
    ".playdreams/personas/civi/agent.md",
    ".playdreams/personas/jen/agent.md",
    ".playdreams/personas/dani/agent.md",
    ".playdreams/engines/web/personas/jen/agent.md",
  ];
  const t = { skills: ["brainstorm", "web-smoke"], agents: ["civi", "jen"], contexts: [] };
  assert.deepEqual(filterTrackSources(src, t), [
    ".playdreams/skills/brainstorm/SKILL.md",
    ".playdreams/engines/web/skills/web-smoke/SKILL.md",
    ".playdreams/personas/civi/agent.md",
    ".playdreams/engines/web/personas/jen/agent.md",
  ]);
  assert.equal(filterTrackSources(src, null), src);
});

test("slimClaudeMd keeps the game region and swaps everything from the doctrine on", () => {
  const tpl = `# T\n\n## This game\n\n${TRACK_CLAUDE_MARKER} -->\n## Track\nslim\n`;
  const old =
    "# G\n\n## This game\nSpace golf.\n\n## Model routing\n| x |\n\n@.playdreams/harness-doctrine.md\n";
  const slim = slimClaudeMd(old, tpl);
  assert.equal(
    slim,
    `# G\n\n## This game\nSpace golf.\n\n${TRACK_CLAUDE_MARKER} -->\n## Track\nslim\n`,
  );
  assert.equal(slimClaudeMd(slim, tpl), slim, "idempotent");
  assert.equal(slimClaudeMd("# nothing recognisable\n", tpl), null);
});

test("an authoritative stock removes shipped harness wiring it does not list, keeps user hooks", () => {
  const H = (f) => ({
    type: "command",
    command: `node "$CLAUDE_PROJECT_DIR/.playdreams/hooks/${f}"`,
  });
  const target = {
    hooks: {
      PreToolUse: [{ matcher: "Write", hooks: [H("pretool-dispatch.mjs"), H("mine.mjs")] }],
      Stop: [{ matcher: "", hooks: [H("stop-dispatch.mjs")] }],
    },
  };
  const stock = {
    hooks: { PreToolUse: [{ matcher: "Read", hooks: [H("block-secret-reads.mjs")] }] },
  };
  const shipped = ["pretool-dispatch.mjs", "stop-dispatch.mjs", "block-secret-reads.mjs"];
  const exists = (b) => b === "mine.mjs" || shipped.includes(b);
  const plain = structuredClone(target);
  mergeHookEntries({ target: plain, stock, shippedHooks: shipped, hookExists: exists });
  assert.ok(JSON.stringify(plain).includes("stop-dispatch"), "non-authoritative keeps it (today)");
  const res = mergeHookEntries({
    target,
    stock,
    shippedHooks: shipped,
    hookExists: exists,
    authoritative: true,
  });
  const files = Object.values(target.hooks).flatMap((gs) =>
    gs.flatMap((g) => g.hooks.map((h) => hookFileOf(h.command))),
  );
  assert.deepEqual(files.sort(), ["block-secret-reads.mjs", "mine.mjs"]);
  assert.equal(target.hooks.Stop, undefined);
  assert.deepEqual(
    res.changes
      .filter((c) => c.op === "remove")
      .map((c) => c.hook)
      .sort(),
    ["pretool-dispatch.mjs", "stop-dispatch.mjs"],
  );
});

// A small but REAL source tree: the shipped web track, stock settings, a few commands and hooks.
function fakeSource() {
  const src = tmp("src");
  const files = [
    ".claude/settings.json",
    ".claude/commands/new-game.md",
    ".claude/commands/select-engine.md",
    ".claude/commands/civi.md",
    ".claude/commands/promote.md",
    ".claude/commands/reconcile.md",
    ".playdreams/mcp-base.json",
    ".playdreams/seed-hashes.json",
    ".playdreams/engines/web/track.json",
    ".playdreams/engines/web/settings.json",
    ".playdreams/engines/web/mcp.json",
    ".playdreams/engines/web/CLAUDE.md",
    ".playdreams/engines/web/AGENTS.md",
    ".playdreams/engines/web/commands/civi.md",
    ".playdreams/engines/web/commands/new-game.md",
  ];
  for (const f of files) put(src, f, real(f));
  const hooks = ["pretool-dispatch", "stop-dispatch", "ownership-grant", "session-dispatch"];
  for (const h of [...hooks, "block-secret-reads", "log-mcp", "log-dispatch", "log-knowledge"])
    put(src, `.playdreams/hooks/${h}.mjs`, "// hook\n");
  put(src, ".playdreams/hooks/precompact-save.mjs", "// hook\n");
  put(src, ".playdreams/hooks/session-memory.mjs", "// hook\n");
  put(src, ".playdreams/hooks/studio-rewake.mjs", "// hook\n");
  put(src, ".playdreams/hooks/studio-session.mjs", "// hook\n");
  const manifest = {
    managed: { directories: [], files: files.filter((f) => !f.includes("/web/")) },
  };
  put(src, ".playdreams/template-manifest.json", JSON.stringify(manifest));
  return src;
}

test("UPDATE of an existing web project removes the old gate wiring and never re-adds it", () => {
  const src = fakeSource();
  const tgt = tmp("tgt");
  const stock = JSON.parse(real(".claude/settings.json"));
  stock.env.MY_KEY = "1"; // customized: the user's own env survives
  stock.hooks.PreToolUse.push({
    matcher: "Bash",
    hooks: [{ type: "command", command: "node scripts/my-lint.mjs" }],
  });
  put(tgt, ".claude/settings.json", JSON.stringify(stock, null, 2));
  put(tgt, ".claude/commands/new-game.md", real(".claude/commands/new-game.md")); // stock
  put(tgt, ".claude/commands/reconcile.md", real(".claude/commands/reconcile.md")); // stock, not on web
  put(tgt, ".claude/commands/select-engine.md", "my own fork\n"); // customized
  const opts = { sourceRoot: src, targetRoot: tgt, engine: "web", gitTracked: () => [] };

  const r1 = install(opts);
  const s = JSON.parse(fs.readFileSync(path.join(tgt, ".claude/settings.json"), "utf8"));
  const files = Object.values(s.hooks).flatMap((gs) =>
    gs.flatMap((g) => g.hooks.map((h) => hookFileOf(h.command) ?? h.command)),
  );
  assert.equal(r1.settingsHooks.status, "merged");
  for (const gate of ["pretool-dispatch.mjs", "stop-dispatch.mjs", "ownership-grant.mjs"])
    assert.ok(!files.includes(gate), `${gate} still wired`);
  assert.ok(files.includes("block-secret-reads.mjs") && files.includes("session-memory.mjs"));
  assert.ok(files.includes("node scripts/my-lint.mjs"), "the user's own hook is kept");
  assert.equal(s.env.MY_KEY, "1");
  // The only turn-end hook on web is the async studio wake (it delivers messages; it is no gate).
  assert.deepEqual(
    s.hooks.Stop.flatMap((g) => g.hooks.map((h) => hookFileOf(h.command))),
    ["studio-rewake.mjs"],
  );
  assert.equal(s.enabledPlugins?.["superpowers@claude-plugins-official"], undefined);
  assert.ok(
    !fs.existsSync(path.join(tgt, ".claude/commands/reconcile.md")),
    "stock command retired",
  );
  assert.ok(r1.removed.includes(".claude/commands/reconcile.md"));
  // The stock /new-game becomes the light web one (the web track ships its own).
  assert.equal(
    fs.readFileSync(path.join(tgt, ".claude/commands/new-game.md"), "utf8"),
    real(".playdreams/engines/web/commands/new-game.md"),
  );
  assert.equal(
    fs.readFileSync(path.join(tgt, ".claude/commands/select-engine.md"), "utf8"),
    "my own fork\n",
  );
  assert.ok(r1.retiredKept.includes(".claude/commands/select-engine.md"));

  const r2 = install(opts);
  assert.equal(r2.settingsHooks.status, "in-sync", "a second update re-adds nothing");
});

test("applyTrack keeps a project's own forward godot version (4.8) on the track write", () => {
  const root = fakeSource();
  put(root, ".playdreams/config.json", JSON.stringify({ engine: "godot", engineVersion: "4.8" }));
  const { applied, lines } = applyTrack({ root, engine: "web" });
  assert.ok(applied, lines.join("\n"));
  const cfg = JSON.parse(fs.readFileSync(path.join(root, ".playdreams/config.json"), "utf8"));
  assert.deepEqual(cfg.engineVersions, { godot: "4.8" });
});

// R3 (Sol review 2026-12-20): a package.json declaration is not an install. Only the installed
// package under node_modules records a version; declared-only stays unset with the neutral line.
test("applyTrack records the web version installed in the root's node_modules (phaser-installed)", () => {
  const root = fakeSource();
  put(root, ".playdreams/config.json", JSON.stringify({ engine: "godot" }));
  put(root, "package.json", JSON.stringify({ dependencies: { phaser: "^4.2.1" } }));
  put(root, "node_modules/phaser/package.json", JSON.stringify({ version: "4.2.1" }));
  const { applied, lines } = applyTrack({ root, engine: "web" });
  assert.ok(applied, lines.join("\n"));
  const cfg = JSON.parse(fs.readFileSync(path.join(root, ".playdreams/config.json"), "utf8"));
  assert.deepEqual(cfg.engineVersions, { web: "phaser-4" });
  assert.equal(detectInstalledVersion({ root, engine: "web" }).source, "phaser-installed");
});

test("applyTrack: phaser only declared in package.json leaves the web version unset", () => {
  const root = fakeSource();
  put(root, ".playdreams/config.json", JSON.stringify({ engine: "godot" }));
  put(root, "package.json", JSON.stringify({ dependencies: { phaser: ">=4" } }));
  const { applied, lines } = applyTrack({ root, engine: "web" });
  assert.ok(applied, lines.join("\n"));
  const cfg = JSON.parse(fs.readFileSync(path.join(root, ".playdreams/config.json"), "utf8"));
  assert.deepEqual(cfg.engineVersions, {});
  assert.ok(
    lines.some((l) => l.includes("no Phaser version detected")),
    lines.join("\n"),
  );
});

test("applyTrack (/select-engine web, migration) switches a production install in place", () => {
  const root = fakeSource(); // an installed project carries the same .playdreams/ tree
  put(root, "CLAUDE.md", real("CLAUDE.md").replace("<!-- Name /", "Space golf.\n<!-- Name /"));
  put(root, ".playdreams/config.json", JSON.stringify({ engine: "godot", engineVersion: "4.7" }));
  put(root, ".claude/commands/select-engine.md", "my fork\n");
  const { applied, lines } = applyTrack({ root, engine: "web" });
  assert.ok(applied, lines.join("\n"));
  const r = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
  assert.equal(JSON.parse(r(".playdreams/config.json")).engine, "web");
  assert.deepEqual(JSON.parse(r(".playdreams/config.json")).engineVersions, { godot: "4.7" });
  assert.deepEqual(Object.keys(JSON.parse(r(".mcp.json")).mcpServers).sort(), [
    "context7",
    "playdreams",
  ]);
  assert.equal(r(".claude/settings.json"), real(".playdreams/engines/web/settings.json"));
  assert.match(r("CLAUDE.md"), /Space golf\./);
  assert.doesNotMatch(r("CLAUDE.md"), /^@\.playdreams\/harness-doctrine\.md/m);
  assert.doesNotMatch(r("CLAUDE.md"), /GENERATED:model-routing/);
  assert.match(r("CLAUDE.md"), /block-secret-reads/);
  assert.equal(
    r(".claude/commands/new-game.md"),
    real(".playdreams/engines/web/commands/new-game.md"),
  );
  assert.equal(r(".claude/commands/select-engine.md"), "my fork\n");
  assert.equal(r(".claude/commands/civi.md"), real(".playdreams/engines/web/commands/civi.md"));
  const again = applyTrack({ root, engine: "web" });
  assert.deepEqual(
    again.lines.filter((l) => /wrote|removed/.test(l) && !/\.mcp\.json/.test(l)),
    [],
    "idempotent",
  );
  assert.equal(applyTrack({ root, engine: "godot" }).applied, false);
});

test("applyTrack keeps every command when commands.showAll is set", () => {
  const root = fakeSource();
  const cfg = { engine: "godot", commands: { showAll: true } };
  put(root, ".playdreams/config.json", JSON.stringify(cfg));
  const { lines } = applyTrack({ root, engine: "web" });
  assert.ok(fs.existsSync(path.join(root, ".claude/commands/reconcile.md")), lines.join("\n"));
  const after = JSON.parse(fs.readFileSync(path.join(root, ".playdreams/config.json"), "utf8"));
  assert.deepEqual(after.commands, { showAll: true });
});

test("an untouched stock settings.json in a web project is replaced by the web settings", () => {
  const src = fakeSource();
  const tgt = tmp("stock");
  put(tgt, ".claude/settings.json", real(".claude/settings.json"));
  install({ sourceRoot: src, targetRoot: tgt, engine: "web", gitTracked: () => [] });
  assert.equal(
    fs.readFileSync(path.join(tgt, ".claude/settings.json"), "utf8"),
    real(".playdreams/engines/web/settings.json"),
  );
});
