// The WEB TRACK, end to end: a fresh `install-into --engine web` composes near-vanilla Claude Code —
// only the three kept hook families (secret reads, telemetry, memory), no gate of any kind, no
// superpowers, two MCP servers (playdreams for design knowledge + the asset bank, context7), the slim CLAUDE.md, and only the track's skills/agents/commands.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { installFresh, SOURCE, walk } from "./engine-track-fixture.mjs";
import { installDifferences } from "./lib/prepared-project-testkit.mjs";
import { hookFileOf } from "./settings-hooks-merge.mjs";

const track = JSON.parse(
  fs.readFileSync(path.join(SOURCE, ".playdreams/engines/web/track.json"), "utf8"),
);
const KEPT_HOOKS = new Set([
  "block-secret-reads.mjs",
  "log-dispatch.mjs",
  "log-mcp.mjs",
  "log-knowledge.mjs",
  "precompact-save.mjs",
  "session-memory.mjs",
  // Art Studio wake wiring on every track (72d24261, deliberate): studio-rewake waits for a studio
  // chat message after a turn ends, registered asyncRewake so it never holds the turn end; and
  // studio-session records the process's permission mode at SessionStart. Neither can deny.
  "studio-rewake.mjs",
  "studio-session.mjs",
  // Puts the files back after an update that was cut off. Says nothing otherwise, and can't deny.
  "update-recover.mjs",
]);
// Hooks a web project may wire on Stop: only an asyncRewake wake, never a turn-end gate.
const ASYNC_STOP_HOOKS = new Set(["studio-rewake.mjs"]);
const GATES =
  /pretool-dispatch|stop-dispatch|session-dispatch|ownership|containment|materiality|memory-replay|concise-directive|projection-drift|art-record|verify|art-verdict|model-routing|guard-generated|stash-scope|worktree-scope|web-decidable/;

let target;
const read = (rel) => fs.readFileSync(path.join(target, rel), "utf8");
const names = (rel) =>
  fs.existsSync(path.join(target, rel)) ? fs.readdirSync(path.join(target, rel)) : [];

before(() => {
  target = installFresh("web");
});
after(() => fs.rmSync(target, { recursive: true, force: true }));

test("a web install holds exactly the shipped files, without the other engines' ones", async () => {
  // The other tests here cover the commands (the track's list) and what the track writes itself.
  const withheld = [
    ...[".claude/commands/", "autoloads/", ".playdreams/code-templates/"],
    ...[".playdreams/engines/godot/", ".playdreams/engines/unity/"],
    ".playdreams/mcp-servers/godot-game-engineering/",
  ];
  const made = [...[".claude/", ".mcp.json", "AGENTS.md", "CLAUDE.md", ".playdreams/config.json"]];
  assert.deepEqual(await installDifferences(target, { withheld, made }), {
    missing: [],
    extra: [],
    wrong: [],
  });
});

test("web settings wire only the kept hook families, one entry point per event", () => {
  const s = JSON.parse(read(".claude/settings.json"));
  // PostToolUseFailure routes a failed Task/Agent to the same kept log-dispatch (c249cb43).
  assert.deepEqual(Object.keys(s.hooks).sort(), [
    "PostToolUse",
    "PostToolUseFailure",
    "PreCompact",
    "PreToolUse",
    "SessionStart",
    // The studio wake (72d24261): asyncRewake only, asserted below — never a turn-end gate.
    "Stop",
  ]);
  const files = new Set();
  for (const groups of Object.values(s.hooks))
    for (const g of groups) for (const h of g.hooks) files.add(hookFileOf(h.command));
  assert.deepEqual([...files].sort(), [...KEPT_HOOKS].sort());
  for (const f of files) assert.doesNotMatch(f, GATES, `${f} is a gate`);
  for (const ev of ["PreToolUse", "PreCompact"])
    assert.equal(s.hooks[ev].flatMap((g) => g.hooks).length, 1, `${ev}: one process`);
  // SessionStart: the memory hook, the permission-mode recorder and the async studio wake, once each.
  const sessionStart = s.hooks.SessionStart.flatMap((g) => g.hooks);
  assert.deepEqual(sessionStart.map((h) => hookFileOf(h.command)).sort(), [
    "session-memory.mjs",
    "studio-rewake.mjs",
    "studio-session.mjs",
    "update-recover.mjs",
  ]);
  for (const h of sessionStart)
    if (hookFileOf(h.command) === "studio-rewake.mjs")
      assert.equal(h.asyncRewake, true, "the SessionStart wake is asyncRewake");
  const stop = s.hooks.Stop.flatMap((g) => g.hooks);
  assert.ok(stop.length > 0);
  for (const h of stop) {
    assert.ok(ASYNC_STOP_HOOKS.has(hookFileOf(h.command)), `${h.command}: not a gate on Stop`);
    assert.equal(h.asyncRewake, true, `${h.command}: asyncRewake, never holds the turn end`);
  }
  assert.equal(s.hooks.SubagentStop, undefined);
});

test("web settings enable no superpowers (or figma) plugin", () => {
  const s = JSON.parse(read(".claude/settings.json"));
  assert.equal(s.enabledPlugins?.["superpowers@claude-plugins-official"], undefined);
  assert.equal(s.enabledPlugins?.["figma@claude-plugins-official"], undefined);
});

test("web .mcp.json carries only context7 and playdreams (design knowledge + assets, unified)", () => {
  assert.deepEqual(Object.keys(JSON.parse(read(".mcp.json")).mcpServers).sort(), [
    "context7",
    "playdreams",
  ]);
});

test("web settings allow the asset bank's tools like the stock settings do", () => {
  const allow = JSON.parse(read(".claude/settings.json")).permissions.allow;
  // The asset bank is served by the unified server (assets_*); the pd- globs retired in M3.2.
  assert.ok(allow.includes("mcp__playdreams__*"), "mcp__playdreams__*");
  assert.deepEqual(
    allow.filter((g) => /^mcp__pd[-_]/.test(g)),
    [],
  );
});

test("web CLAUDE.md is the slim track file: no doctrine import, states the kept hooks", () => {
  const md = read("CLAUDE.md");
  assert.doesNotMatch(md, /@\.playdreams\/harness-doctrine\.md/);
  assert.doesNotMatch(md, /GENERATED:model-routing/);
  assert.ok(md.length < 6000, `CLAUDE.md is ${md.length} bytes`);
  for (const must of ["block-secret-reads", "no gates", "Civi", "Jen", "dev server", "secret"])
    assert.match(md, new RegExp(must, "i"));
  assert.doesNotMatch(read("AGENTS.md"), /harness-doctrine\.md/);
});

test("web projects only the track's skills and agents, and no contexts", () => {
  assert.deepEqual(names(".claude/skills").sort(), [...track.skills].sort());
  assert.deepEqual(names(".claude/agents").sort(), track.agents.map((a) => `${a}.md`).sort());
  assert.deepEqual(names(".claude/contexts"), []);
  assert.match(read(".claude/agents/jen.md"), /art-gen\.mjs generate --model gpt-image-2\.5-flare/);
  assert.doesNotMatch(read(".claude/agents/jen.md"), /art-direction\.json/);
});

test("web ships only the track's commands, with the web adopt commands", () => {
  assert.deepEqual(names(".claude/commands").sort(), [...track.commands].sort());
  for (const c of ["civi.md", "jen.md"])
    assert.doesNotMatch(read(`.claude/commands/${c}`), /ownership\.mjs|set-track/);
});

test("every generated .claude file of the web install has a canonical source in the track", () => {
  const all = walk(target, ".claude");
  assert.ok(all.every((f) => !/\/(gds-|reference-|economy-|write-plan|execute-plan)/.test(f)));
});
