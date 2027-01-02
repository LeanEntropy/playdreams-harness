// The Codex files of a web project (codex-target.mjs, host.mjs), built from the real sources into a
// small made-up project: no installer, no Codex, no model.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { decide } from "../../hooks/guard-generated.mjs";
import { HARNESS_ROOT } from "../paths.mjs";
import { INSTRUCTIONS } from "../playdreams-mcp/jsonrpc-stdio.mjs";
import { build, checkDrift, prune } from "../projection-build.mjs";
import { agentsBlock } from "./codex-block.mjs";
import {
  AGENTS_FILE,
  BLOCK_END,
  codexCommands,
  HOOK_COMMAND,
  hookEntries,
  RECOVER_COMMAND,
  withBlock,
  withHooks,
  withoutBlock,
} from "./codex-target.mjs";
import { trackSeedRel } from "./engine-track.mjs";
import { CODEX_HOOKS, codexVersionNote, MIN_CODEX, pickHost } from "./host.mjs";
import { liveAttribution } from "./persona-rev.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const src = (rel) => fs.readFileSync(join(HARNESS_ROOT, rel), "utf8");
const TRACK = JSON.parse(src(".playdreams/engines/web/track.json"));
const CODEX_COMMANDS = codexCommands(fs, HARNESS_ROOT, "web");
// The web version of a command where there is one, as the installer picks it.
const commandSource = (n) =>
  trackSeedRel(TRACK, "web", `.playdreams/commands/${n}.md`) ?? `.playdreams/commands/${n}.md`;

function put(root, rel, body) {
  fs.mkdirSync(dirname(join(root, rel)), { recursive: true });
  fs.writeFileSync(join(root, rel), body);
}
const read = (root, rel) => fs.readFileSync(join(root, rel), "utf8");
const has = (root, rel) => fs.existsSync(join(root, rel));

function files(root, dir = "") {
  return fs.readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    return e.isDirectory() ? files(root, rel) : [rel];
  });
}

function webProject(config = { engine: "web", host: "codex" }) {
  const root = makeTempDir("codex-target-");
  for (const rel of ["personas", "skills", "engines/web/skills", "engines/web/personas"])
    fs.cpSync(join(HARNESS_ROOT, ".playdreams", rel), join(root, ".playdreams", rel), {
      recursive: true,
    });
  for (const rel of [
    "engines/web/track.json",
    "mcp-base.json",
    "scripts/playdreams-mcp/pinned-catalogue.json",
    "scripts/playdreams-mcp/local-tools.json",
  ])
    put(root, `.playdreams/${rel}`, src(`.playdreams/${rel}`));
  for (const n of TRACK.commands)
    put(root, `.playdreams/commands/${n}`, src(commandSource(n.replace(/\.md$/, ""))));
  put(root, ".playdreams/config.json", JSON.stringify(config));
  return root;
}
const generated = (root) => files(root).filter((f) => !f.startsWith(".playdreams/"));

test("a Codex web project gets the Codex files and no Claude file; a second build changes nothing", () => {
  const root = webProject();
  const { notes, errors } = build({ root });
  assert.deepEqual([notes, errors], [[], []]);
  const out = generated(root);
  assert.ok(out.includes(".agents/skills/web-smoke/SKILL.md"));
  assert.deepEqual(
    out.filter((f) => !f.startsWith(".agents/skills/")),
    [CODEX_HOOKS, AGENTS_FILE],
  );
  const skills = new Set(out.map((f) => f.split("/")[2]).filter(Boolean));
  assert.deepEqual([...skills].sort(), [...TRACK.skills, ...CODEX_COMMANDS].sort());

  const bytes = () => generated(root).map((f) => [f, read(root, f)]);
  const before = bytes();
  assert.deepEqual(checkDrift(root), []);
  build({ root });
  assert.deepEqual(bytes(), before);
});

test("no word that only Codex knows is left in the generated skills", () => {
  const root = webProject();
  build({ root });
  const claudeOnly =
    /Task\(|subagent_type|AskUserQuestion|ToolSearch|\$ARGUMENTS|CLAUDE_|\.claude\/|\/mcp(?![\w-])|run_in_background|Claude Code|allowed-tools|^!/m;
  const all = fs.readdirSync(join(HARNESS_ROOT, ".playdreams/commands")).map((f) => f.slice(0, -3));
  const slash = new RegExp(`(?<![\\w./-])/(${all.join("|")}|write-plan)(?![\\w/-])`);
  for (const f of generated(root).filter((f) => f.startsWith(".agents/"))) {
    assert.doesNotMatch(read(root, f), claudeOnly, f);
    assert.doesNotMatch(read(root, f), slash, f);
  }
});

test("a command is a named skill that runs only on request, and a role lies beside its skill", () => {
  const root = webProject();
  build({ root });
  for (const n of CODEX_COMMANDS) {
    assert.match(read(root, `.agents/skills/${n}/SKILL.md`), new RegExp(`^---\nname: ${n}\n`));
    assert.match(
      read(root, `.agents/skills/${n}/agents/openai.yaml`),
      /^# GENERATED .*\npolicy:\n {2}allow_implicit_invocation: false\n$/,
    );
  }
  assert.match(read(root, ".agents/skills/new-game/SKILL.md"), /adopt Civi \(`\$civi`\)/);
  assert.match(read(root, ".agents/skills/jen/role.md"), /# Jen — art on request \(web track\)/);
  assert.equal(liveAttribution("jen", { root }).revSource, "live");
});

test("AGENTS.md: the block is first and small, the user's text keeps every byte", () => {
  const block = agentsBlock("web");
  assert.ok(Buffer.byteLength(block) <= 2048);
  for (const own of ["# Mine\r\n\r\nrule\r\n", "\uFEFFno newline", "\n\n# Mine\n", ""]) {
    const once = withBlock(own);
    assert.ok(once.replace(/^\uFEFF/, "").startsWith("<!-- PLAYDREAMS BEGIN"));
    assert.equal(withoutBlock(once), own);
    assert.equal(withBlock(once), once);
  }
  const old = `mine above\n${block.replace("(web, on Codex)", "(old text)")}\n\nmine below\n`;
  assert.equal(withBlock(old), `${block}\n\nmine above\nmine below\n`);
  assert.equal(withBlock(`${BLOCK_END}\nmine\n`), null, "a damaged block is left alone");
});

test("the build says when Codex cannot see the block or the end of AGENTS.md", () => {
  const root = webProject();
  put(root, "AGENTS.override.md", "x");
  put(root, AGENTS_FILE, "x".repeat(32 * 1024));
  const { notes } = build({ root });
  assert.match(notes.join("\n"), /cuts the end[\s\S]*AGENTS\.override\.md hides/);
});

test("hooks.json: the user's entries keep every byte, a file we cannot keep is not written", () => {
  const mine = { type: "command", command: "node mine.mjs", timeout: 5 };
  const own = { description: "x", hooks: { PreToolUse: [{ hooks: [mine] }], Stop: [] } };
  const text = JSON.stringify(own, null, "\t").replaceAll("\n", "\r\n");
  const merged = withHooks(text, "web").text;
  assert.deepEqual(withHooks(merged, "web"), { text: merged });
  const value = JSON.parse(merged);
  assert.deepEqual(value.hooks.PreToolUse[0].hooks, [
    mine,
    hookEntries("web").hooks.PreToolUse[0].hooks[0],
  ]);
  value.hooks.PreToolUse[0].hooks.pop();
  value.hooks.Stop.pop();
  for (const event of Object.keys(hookEntries("web").hooks))
    if (!(event in own.hooks)) delete value.hooks[event];
  assert.equal(JSON.stringify(value, null, "\t").replaceAll("\n", "\r\n"), text);

  for (const bad of ["{ // mine\n}", JSON.stringify(own)]) {
    const root = webProject();
    put(root, CODEX_HOOKS, bad);
    assert.match(build({ root }).notes.join("\n"), /was NOT changed[\s\S]*codex-hook\.mjs/);
    assert.equal(read(root, CODEX_HOOKS), bad);
    assert.deepEqual(checkDrift(root), []);
  }
});

// Codex asks for trust again when this text changes. Change it only with a note to every user.
test("the hook start line never changes, and starts the program from a subfolder", () => {
  assert.equal(
    HOOK_COMMAND,
    `node -e "const{existsSync}=require('fs'),P=require('path'),{pathToFileURL}=require('url');const rel=process.argv[1];let d=process.cwd();for(;;){const s=P.join(d,rel);if(existsSync(s)){process.chdir(d);process.argv[1]=s;import(pathToFileURL(s).href);break}const up=P.dirname(d);if(up===d){console.error('[playdreams] '+rel+' not found in '+process.cwd()+' or any parent folder; start codex inside the project');process.exit(1)}d=up}" -- .playdreams/hooks/codex-hook.mjs`,
  );
  assert.equal(
    RECOVER_COMMAND,
    HOOK_COMMAND.replace("hooks/codex-hook.mjs", "hooks/update-recover.mjs"),
  );
  const root = makeTempDir("codex-hook-line-");
  put(root, ".playdreams/hooks/codex-hook.mjs", "process.stdin.pipe(process.stdout);\n");
  fs.mkdirSync(join(root, "a/b"), { recursive: true });
  const opts = { cwd: join(root, "a/b"), input: "event", encoding: "utf8" };
  const r = spawnSync(HOOK_COMMAND, {
    ...opts,
    shell: true,
    windowsHide: true,
    env: spawnEnvForTests(),
  });
  assert.deepEqual([r.status, r.stdout], [0, "event"], r.stderr);
});

test("a user's own skill wins over ours, and prune and the edit guard leave it alone", () => {
  const root = webProject();
  const mine = "---\nname: brainstorm\ndescription: mine\n---\nmine\n";
  put(root, ".agents/skills/brainstorm/SKILL.md", mine);
  put(root, ".claude/agents/old.md", "someone's Claude file\n");
  assert.match(build({ root }).notes.join("\n"), /\.agents\/skills\/brainstorm is your own skill/);
  fs.rmSync(join(root, ".playdreams/commands/jen.md"));
  assert.deepEqual(checkDrift(root).sort(), [
    "stale: .agents/skills/jen/SKILL.md",
    "stale: .agents/skills/jen/agents/openai.yaml",
  ]);
  prune(root);
  assert.ok(!has(root, ".agents/skills/jen/SKILL.md"));
  assert.equal(read(root, ".agents/skills/brainstorm/SKILL.md"), mine);
  assert.ok(has(root, ".claude/agents/old.md"));
  const edit = (f) => decide({ tool_input: { file_path: join(root, f) } }, root).block;
  assert.equal(edit(".agents/skills/brainstorm/SKILL.md"), false);
  assert.equal(edit(".agents/skills/web-smoke/SKILL.md"), true);
});

test("the tool server's instructions name no ToolSearch and no listener", () => {
  assert.doesNotMatch(INSTRUCTIONS, /ToolSearch|listener|launcher/);
  assert.match(INSTRUCTIONS, /call chat_read at the start of every turn/);
});

test("the Codex version: a note for an older, newer or missing one, none for the recorded one", async () => {
  const note = (out) => codexVersionNote(async () => out);
  assert.equal(await note(`codex-cli ${MIN_CODEX}\n`), null);
  assert.match(
    await note("codex-cli 0.170.0"),
    /0\.170\.0 is older .*npm install -g @openai\/codex/,
  );
  assert.match(await note(`codex-cli ${MIN_CODEX}-alpha.2`), /is older/);
  assert.match(await note("codex-cli 9.0.0"), /9\.0\.0 is newer .*untested/);
  assert.match(await note(undefined), /not found.*npm install -g/);
});

test("an install is for Codex, and --host with another name stops it", () => {
  assert.deepEqual(pickHost({}), {});
  assert.deepEqual(pickHost({ asked: "codex" }), {});
  assert.match(pickHost({ asked: "claude" }).stop, /for Codex\. Leave out --host/);
});
