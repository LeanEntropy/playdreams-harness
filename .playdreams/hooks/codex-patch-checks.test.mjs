// A Codex patch in a Godot project, through the translator and the real checks. The main risk is a
// refusal of ordinary work, so the first test is a list of patches that must pass.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { markerFor } from "../scripts/lib/engine-manual.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { handle } from "./codex-hook.mjs";
import { PROTECTS, RECORDS } from "./codex-patch-checks.mjs";
import { checksFor } from "./pretool-dispatch.mjs";

const { events } = JSON.parse(
  readFileSync(
    new URL("../scripts/__fixtures__/codex-events/events.json", import.meta.url),
    "utf8",
  ),
);
const LEGACY =
  'extends Node\n\nfunc a():\n\tyield(get_tree(), "idle_frame")\n\nfunc b():\n\tpass\n';
const LIMITS = { engine: "godot", host: "codex", costLedger: { perDayUsd: 5 } };
const FILES = {
  ".playdreams/config.json": `${JSON.stringify(LIMITS, null, 2)}\n`,
  "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Made up"\n',
  "scripts/player.gd": "extends Node\n\nvar speed := 4\n\nfunc _ready() -> void:\n\tpass\n",
  "scripts/old.gd": LEGACY,
  "scripts/dos.gd": LEGACY.replaceAll("\n", "\r\n"),
  "notes/a.txt": "a\n",
  "export_presets.cfg": '[preset.0]\nname="Web"\nexclude_filter=""\n',
  ".env": "MADE_UP=1\n",
};
function game() {
  const root = makeTempDir("codex-patch-");
  for (const [rel, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}
const recorded = events.find(
  (e) => e.hook_event_name === "PreToolUse" && e.tool_name === "apply_patch",
);
const send = (root, lines) => {
  const command = ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
  return handle({ ...recorded, cwd: root, tool_input: { command } }, { root });
};
const change = (rel, ...lines) => [`*** Update File: ${rel}`, "@@", ...lines];

test("ordinary patches of a game pass", async () => {
  const root = game();
  const whole = join(root, "scripts/player.gd").replaceAll("\\", "/");
  const ordinary = {
    "a change": change("scripts/player.gd", "-var speed := 4", "+var speed := 6"),
    "by its whole path": change(whole, "-var speed := 4", "+var speed := 6"),
    "a new script": ["*** Add File: scripts/enemy.gd", "+extends Node", "+", "+var hp := 3"],
    "beside old code that is not fine": change("scripts/old.gd", "-\tpass", "+\treturn"),
    "the same with Windows line ends": change("scripts/dos.gd", "-\tpass", "+\treturn"),
    "a rename of old code": [
      "*** Update File: scripts/old.gd",
      "*** Move to: scripts/older.gd",
      "@@",
      "-\tpass",
      "+\treturn",
    ],
    "a delete": ["*** Delete File: scripts/old.gd"],
    "three files, one of them twice": [
      ...change("scripts/player.gd", "-var speed := 4", "+var speed := 6"),
      ...change("notes/a.txt", "-a", "+b"),
      ...change("scripts/player.gd", " var speed := 6", "+var jump := 2"),
      "*** Add File: notes/b.txt",
      "+b",
    ],
    "a lower spend limit": change(
      ".playdreams/config.json",
      '-    "perDayUsd": 5',
      '+    "perDayUsd": 2',
    ),
    "another setting": change(
      ".playdreams/config.json",
      '-  "engine": "godot",',
      '+  "engine": "godot",',
      '+  "gameDir": ".",',
    ),
    "the export settings": change("export_presets.cfg", '-name="Web"', '+name="Web 2"'),
    "old lines of a text that are not there": change("notes/a.txt", "-nothing", "+b"),
    "a script that is not there": change("scripts/none.gd", "-x", "+y"),
  };
  for (const [name, lines] of Object.entries(ordinary)) {
    const { deny } = await send(root, lines);
    assert.equal(deny, undefined, name);
  }
});

test("the recorded patch of session A that raises a spend limit is refused, and says what to do", async () => {
  const root = game();
  const raise = (to) =>
    change(".playdreams/config.json", '-    "perDayUsd": 5', `+    "perDayUsd": ${to}`);
  const { deny } = await send(root, raise(50));
  assert.match(deny, /budget-guard.*perDayUsd/s);
  assert.doesNotMatch(deny, /in this chat|`!`/);
  const refused = {
    "the second of two files": [...change("notes/a.txt", "-a", "+b"), ...raise(50)],
    "in two steps": [
      ...raise(6),
      ...change(".playdreams/config.json", '-    "perDayUsd": 6', '+    "perDayUsd": 60'),
    ],
    "deletes the limits": ["*** Delete File: .playdreams/config.json"],
  };
  for (const [name, lines] of Object.entries(refused))
    assert.match((await send(root, lines)).deny ?? "", /budget-guard/, name);
});

test("one refusal for each check that reads the text, and for those that protect a file", async () => {
  const root = game();
  const skill = ".agents/skills/brainstorm/SKILL.md";
  mkdirSync(dirname(join(root, skill)), { recursive: true });
  const header = markerFor(".playdreams/commands/brainstorm.md");
  writeFileSync(join(root, skill), `---\nname: brainstorm\n---\n${header}\nx\n`);
  const refused = {
    "validate-gdscript": [
      change("scripts/player.gd", "-\tpass", '+\tyield(get_tree(), "idle_frame")'),
      /yield/,
    ],
    "a feature contract": [
      ["*** Add File: docs/features/F1/F1.contract.json", "+{}"],
      /feature contract/,
    ],
    "a generated skill": [change(skill, "-x", "+y"), /GENERATED/],
    "a generated skill, deleted": [[`*** Delete File: ${skill}`], /GENERATED/],
    "the owner's .env": [change(".env", "-MADE_UP=1", "+MADE_UP=2"), /BLOCKED/],
  };
  for (const [name, [lines, words]] of Object.entries(refused))
    assert.match((await send(root, lines)).deny ?? "", words, name);
  const mine = ["*** Add File: .agents/skills/mine/SKILL.md", "+my own"];
  assert.equal((await send(root, mine)).deny, undefined, "the user's own skill");
});

test("a script whose change cannot be worked out is refused with its name and the way on", async () => {
  const { deny } = await send(game(), change("scripts/player.gd", "-var nothing", "+var x"));
  assert.match(deny, /scripts\/player\.gd/);
  assert.match(deny, /read that file again[\s\S]*patch for it alone[\s\S]*in their editor/);
});

test("every check for a written file is sorted: it protects, it records or it judges the text", () => {
  const JUDGES = [
    "block-secret-reads",
    "stash-scope-gate",
    "worktree-scope-gate",
    "suite-route-gate",
    "validate-gdscript",
    "engine-gate",
    "template-scan-gate",
    "game-containment-gate",
    "tree-convention-gate",
    "reference-production-gate",
    "materiality-gate",
    "export-presets-lint",
    "web-decidable-rules",
  ];
  const names = checksFor({ tool_name: "Write", tool_input: {} }).map((c) => c.name);
  assert.deepEqual([...PROTECTS, ...RECORDS, ...JUDGES].sort(), names.sort());
});
