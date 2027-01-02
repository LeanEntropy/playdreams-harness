// @policy-exempt: reads the shipped sources of two engines to build a small project from them
// The Codex files of a Godot and a Unity project, built from the real sources into a small made-up
// project: no installer, no engine, no Codex, no model.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { decide as guardDecide } from "../../hooks/compat-policy-guard.mjs";
import { HARNESS_ROOT } from "../paths.mjs";
import { build, checkDrift } from "../projection-build.mjs";
import { agentsBlock } from "./codex-block.mjs";
import { codexCommands } from "./codex-target.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const ENGINES = ["godot", "unity"];
const src = (rel) => fs.readFileSync(join(HARNESS_ROOT, rel), "utf8");
const has = (rel) => fs.existsSync(join(HARNESS_ROOT, rel));
const COMMANDS = fs
  .readdirSync(join(HARNESS_ROOT, ".playdreams/commands"))
  .filter((f) => f.endsWith(".md"));

function put(root, rel, body) {
  fs.mkdirSync(dirname(join(root, rel)), { recursive: true });
  fs.writeFileSync(join(root, rel), body);
}

const made = new Map();
/** The project of `engine`, built once. */
function project(engine) {
  if (made.has(engine)) return made.get(engine);
  const root = makeTempDir(`codex-${engine}-`);
  for (const rel of ["personas", "skills", `engines/${engine}/skills`])
    fs.cpSync(join(HARNESS_ROOT, ".playdreams", rel), join(root, ".playdreams", rel), {
      recursive: true,
    });
  for (const rel of ["mcp-base.json", "scripts/playdreams-mcp/pinned-catalogue.json"])
    put(root, `.playdreams/${rel}`, src(`.playdreams/${rel}`));
  const tools = ".playdreams/scripts/playdreams-mcp/local-tools.json";
  put(root, tools, src(tools));
  for (const f of COMMANDS)
    put(root, `.playdreams/commands/${f}`, src(`.playdreams/commands/${f}`));
  put(root, ".playdreams/config.json", JSON.stringify({ engine }));
  const { notes, errors } = build({ root });
  assert.deepEqual([notes, errors], [[], []]);
  made.set(engine, root);
  return root;
}

function texts(root, dir = ".agents") {
  return fs.readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return texts(root, rel);
    return rel.endsWith(".md") ? [[rel, fs.readFileSync(join(root, rel), "utf8")]] : [];
  });
}

test("a command and a skill of the same name are one skill: the skill's own text", () => {
  const root = makeTempDir("codex-same-name-");
  put(root, ".playdreams/config.json", JSON.stringify({ engine: "godot" }));
  put(root, ".playdreams/mcp-base.json", src(".playdreams/mcp-base.json"));
  put(root, ".playdreams/commands/teardown.md", "---\ndescription: x\n---\nInvoke the skill.\n");
  put(
    root,
    ".playdreams/skills/teardown/SKILL.md",
    "---\nname: teardown\ndescription: x\n---\nThe steps.\n",
  );
  assert.deepEqual(codexCommands(fs, root), []);
  build({ root });
  assert.match(
    fs.readFileSync(join(root, ".agents/skills/teardown/SKILL.md"), "utf8"),
    /The steps/,
  );
});

for (const engine of ENGINES) {
  test(`${engine}: a second build changes nothing, and there is no Claude file`, () => {
    const root = project(engine);
    assert.deepEqual(checkDrift(root), []);
    for (const rel of [".claude", "CLAUDE.md", ".mcp.json"])
      assert.equal(fs.existsSync(join(root, rel)), false, rel);
    for (const c of [
      "promote",
      "execute-plan",
      "save-context-with-prompt",
      "select-engine",
      "learn",
    ])
      assert.ok(fs.existsSync(join(root, `.agents/skills/${c}/SKILL.md`)), c);
  });

  test(`${engine}: the session itself answers the Studio, and an upload is approved outside Codex`, () => {
    const read = (n) =>
      fs.readFileSync(join(project(engine), `.agents/skills/${n}/SKILL.md`), "utf8");
    const studio = read("art-studio");
    assert.match(
      studio,
      /`studio_open`[\s\S]*outside the sandbox[\s\S]*`chat_read`[\s\S]*\$playdreams-keys/,
    );
    assert.doesNotMatch(studio, /studio_jen|studio-jen|listener|terminal window/);
    const upload = read("publish-to-mobile-store");
    assert.match(upload, /own terminal[\s\S]*store-deploy\.mjs approve --manifest/);
    assert.doesNotMatch(upload, /in this chat|chat hook|cannot be approved/);
  });

  test(`${engine}: no word that only Codex knows is left in a generated text`, () => {
    const claudeOnly =
      /Task\(|`Task`|Task tool|subagent_type|AskUserQuestion|ToolSearch|\$ARGUMENTS|CLAUDE_|\.claude\/|`\.mcp\.json|\/mcp(?![\w.-])|run_in_background|Claude Code|Claude-in-Chrome|Skill tool|Task(?:Create|Update|List)|TodoWrite|with the Artifact tool|claude --agent|allowed-tools|transcript-search|\{\{args\}\}|^!|`! /m;
    const slash = new RegExp(
      `(?<![\\w./>*-])/(${COMMANDS.map((f) => f.slice(0, -3)).join("|")}|write-plan|execute-plan)(?![\\w/-]|\\.\\w)`,
    );
    const bad = [];
    for (const [rel, text] of texts(project(engine)))
      for (const re of [claudeOnly, slash]) {
        const m = re.exec(text);
        if (m) bad.push(`${rel}: ${text.slice(Math.max(0, m.index - 60), m.index + 60)}`);
      }
    assert.deepEqual(bad, []);
  });

  test(`${engine}: the block is small, names the two manuals and no web text`, () => {
    const text = agentsBlock(engine);
    assert.ok(Buffer.byteLength(text) <= 2048);
    for (const rel of [
      ".playdreams/harness-doctrine.md",
      `.playdreams/engines/${engine}/doctrine.md`,
    ]) {
      assert.ok(text.includes(rel), rel);
      assert.ok(has(rel), rel);
    }
    assert.doesNotMatch(text, /engines\/web/);
    assert.match(text, /implementer-brief\.mjs/);
  });
}

test("the review by Claude: a web project gets the same one, only on request, and works without Claude", () => {
  const skill = ".agents/skills/claude-review/SKILL.md";
  const [web, godot] = ["web", "godot"].map((e) =>
    fs.readFileSync(join(project(e), skill), "utf8"),
  );
  assert.equal(web, godot);
  assert.match(web, /If it is missing, that is no error\. Say only this line, then go on/);
  assert.match(agentsBlock("web"), /only when the user asks: `\$claude-review`/);
  assert.ok(Buffer.byteLength(agentsBlock("web")) <= 2048);
});

test("the review by Claude: it can only read", () => {
  const text = fs.readFileSync(
    join(project("godot"), ".agents/skills/claude-review/SKILL.md"),
    "utf8",
  );
  const lines = text.split("\n").filter((l) => l.trim().startsWith("claude -p"));
  assert.equal(lines.length, 1);
  for (const flag of [
    '--restricted --tools "Read,Grep,Glob" ',
    '--disallowedTools "Read(./.env)" "Read(./.env.*)" ',
    "--strict-mcp-config --model opus --max-budget-usd 5",
  ])
    assert.ok(lines[0].includes(flag), flag);
  assert.doesNotMatch(lines[0], /Bash|Write|Edit|skip-permissions|permission-mode/);
  const command = lines[0].trim();
  const refused = (c, tool_name) =>
    guardDecide({ tool_name, tool_input: { command: c }, cwd: "C:/game" }).block;
  for (const tool of ["Bash", "PowerShell"]) {
    assert.equal(refused(command, tool), false, `${tool}: our own guard refuses the review`);
    for (const other of [
      command.replace("Read,Grep,Glob", "Read,Write"),
      `${command} > .playdreams/compat-keys.json`,
      `${command}; rm .playdreams/compat-keys.json`,
    ])
      assert.equal(refused(other, tool), true, `${tool}: ${other}`);
  }
  for (const brief of text.match(/\.playdreams\/(?:workers|agent-extensions)\/[\w-]+\.md/g))
    assert.ok(has(brief), brief);
});

test("a child agent gets its brief as its first step, and the contract is pasted", () => {
  const text = fs.readFileSync(
    join(project("godot"), ".agents/skills/execute-plan/SKILL.md"),
    "utf8",
  );
  assert.match(text, /first step is `node \.playdreams\/scripts\/implementer-brief\.mjs`/);
  assert.match(text, /implementer-brief\.mjs --kind reviewer/);
  assert.match(text, /feature-contract\.mjs render <ID>/);
  // codex-feature-flow.test.mjs shows that the checks do this on Codex.
  assert.match(text, /exhausted, the dispatch is denied/);
});
