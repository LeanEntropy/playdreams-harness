// Every slash command the harness tells a user to type exists in that project's shipped command set.
// A web user was told "restart Claude Code and run /new-game" while the web track shipped no
// /new-game; this pins the rule for every track (godot, unity, web) and the art profile, over the
// install closing lines, the onboarding hand-off, the sign-in lines and the web track's own texts.
// It also pins that /new-game stays OPTIONAL on web: no wired hook blocks a game written without it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isEngineForeign } from "./engine-files.mjs";
import { readTrack } from "./engine-track.mjs";
import { existingGameNextStep, nextStepLines, startCommandFor } from "./install-next-steps.mjs";
import { NO_TRIAL_LINE, TRIAL_LINE } from "./install-sign-in.mjs";
import { shipsCommand } from "./listed-commands.mjs";
import { doneLines, renderReportMd } from "./onboard-output.mjs";
import { reconnectLine } from "./pd-key-login.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const BUILT_IN = new Set(["mcp", "clear", "compact"]); // Claude Code's own commands
// A slash command: "/name" not inside a path or URL (no word, dot, slash or colon right before it).
// A backtick right after a word or dot (".env`/key") is prose, not a command.
const SLASH = /(?<![\w./:\\-])(?<![\w.]`)\/([a-z][a-z0-9-]*[a-z0-9])(?![\w/\\-]|\.\w)/g;
const commandsIn = (text) => [...String(text).matchAll(SLASH)].map((m) => m[1]);

/** The commands (and slash-invocable skills) a track ships. */
function shipped(engine) {
  if (engine === "art") {
    const files = JSON.parse(
      fs.readFileSync(
        path.join(ROOT, ".playdreams/scripts/__fixtures__/install-profile/art-files.json"),
        "utf8",
      ),
    );
    const list = Array.isArray(files) ? files : (files.files ?? Object.keys(files));
    return new Set(list.flatMap((f) => /^\.claude\/commands\/([^/]+)\.md$/.exec(f)?.[1] ?? []));
  }
  const track = readTrack(fs, ROOT, engine);
  if (track)
    return new Set([...track.commands.map((c) => c.replace(/\.md$/, "")), ...track.skills]);
  return new Set(
    fs
      .readdirSync(path.join(ROOT, ".claude/commands"))
      .filter((f) => lists(engine, `.claude/commands/${f}`))
      .map((f) => f.replace(/\.md$/, "")),
  );
}

/** Does a game project of `engine` (no track) list this command? */
const lists = (engine, rel) =>
  !isEngineForeign(rel, engine) && shipsCommand(rel, { targetRoot: path.join(ROOT, "no-game") });

function assertShips(engine, text, where) {
  const have = shipped(engine);
  for (const c of commandsIn(text))
    assert.ok(
      have.has(c) || BUILT_IN.has(c),
      `${where} (${engine}) prints /${c}, not shipped:\n${text}`,
    );
}

const report = (engine) => ({
  target: "/x",
  engine,
  engineVersion: "1",
  engineConfidence: "high",
  engineSupported: true,
  engineMarkers: [],
  isGame: true,
  isGameSignals: [],
  gdd: { found: false, candidates: [] },
  stage: "early",
});

test("the regex finds commands and skips paths and URLs", () => {
  assert.deepEqual(commandsIn("type: /new-game, or /civi. See .playdreams/scripts/x.mjs"), [
    "new-game",
    "civi",
  ]);
  assert.deepEqual(commandsIn("https://a.b/new-game and src/main.ts"), []);
});

for (const engine of ["godot", "unity", "web"]) {
  test(`${engine}: every printed next-step command is one the track ships`, () => {
    for (const o of [
      {},
      { existingGame: true },
      { gitRepo: false },
      { trial: { status: "no-trial" } },
    ])
      assertShips(
        engine,
        nextStepLines({ engine, ...o }).join("\n"),
        `nextStepLines ${JSON.stringify(o)}`,
      );
    assertShips(engine, existingGameNextStep(engine).command, "existingGameNextStep");
    assertShips(engine, startCommandFor(engine).lines.join("\n"), "startCommandFor");
    assertShips(engine, renderReportMd(report(engine)), "onboard report");
    assertShips(engine, doneLines(engine, "/x").join("\n"), "onboard done lines");
    assertShips(engine, `${TRIAL_LINE}\n${NO_TRIAL_LINE}`, "trial lines");
  });
}

test("no command or shared skill sends a game project to a command it does not list", () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
  const commands = fs
    .readdirSync(path.join(ROOT, ".claude/commands"))
    .map((f) => `.claude/commands/${f}`);
  const skills = fs
    .readdirSync(path.join(ROOT, ".playdreams/skills"))
    .map((d) => `.playdreams/skills/${d}/SKILL.md`)
    .filter((rel) => fs.existsSync(path.join(ROOT, rel)));
  for (const engine of ["godot", "unity"]) {
    const hidden = commands
      .filter((rel) => !lists(engine, rel))
      .map((rel) => path.basename(rel, ".md"));
    assert.equal(hidden.length, engine === "godot" ? 2 : 3);
    for (const rel of [...commands.filter((c) => lists(engine, c)), ...skills])
      assert.deepEqual(
        commandsIn(read(rel)).filter((c) => hidden.includes(c)),
        [],
        `${rel} (${engine})`,
      );
  }
});

test("art profile: every printed next-step command is one the profile ships", () => {
  assertShips("art", nextStepLines({ profile: "art" }).join("\n"), "nextStepLines art");
});

test("a track without /new-game is told to describe the game, never a command", () => {
  const n = startCommandFor("web", { track: { commands: ["civi.md"] } });
  assert.equal(n.command, null);
  assert.deepEqual(commandsIn(n.lines.join("\n")), []);
  assert.match(n.lines.join("\n"), /tell Claude what game you want to make/);
});

test("web: /new-game is offered beside just describing the game, never REQUIRED", () => {
  const t = nextStepLines({ engine: "web" }).join("\n");
  assert.match(t, /type: \/new-game, or just tell Claude what game you want to make/);
  assert.doesNotMatch(t, /Start your game \(REQUIRED\)/);
  assert.match(nextStepLines({ engine: "godot" }).join("\n"), /Start your game \(REQUIRED\)/);
});

test("web: the track's own command and CLAUDE.md texts name only shipped commands", () => {
  const track = readTrack(fs, ROOT, "web");
  for (const [rel, src] of Object.entries(track.seeds)) {
    if (rel === ".claude/settings.json") continue;
    const text = fs.readFileSync(path.join(ROOT, ".playdreams/engines/web", src), "utf8");
    // A web /new-game run in a Godot/Unity project points at that project's flow (/select-engine).
    assertShips("web", text.replaceAll("/select-engine", ""), rel);
  }
});

test("sign-in finish on a web project names no command the web track lacks", () => {
  const dir = makeTempDir("nsc-web-");
  try {
    const mcp = JSON.parse(fs.readFileSync(path.join(ROOT, ".playdreams/mcp-base.json"), "utf8"));
    fs.writeFileSync(path.join(dir, ".mcp.json"), JSON.stringify(mcp));
    fs.mkdirSync(path.join(dir, ".playdreams"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".playdreams/config.json"), JSON.stringify({ engine: "web" }));
    const line = reconnectLine(dir);
    assertShips("web", line, "reconnectLine");
    assert.doesNotMatch(line, /new-game|setup-game/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("web: a fresh project with no /new-game run can write game files and run smoke/capture", () => {
  const settings = JSON.parse(
    fs.readFileSync(path.join(ROOT, ".playdreams/engines/web/settings.json"), "utf8"),
  );
  // A hook registered asyncRewake never holds the turn end (the studio wake, 72d24261): not a gate.
  const blocking = ["Stop", "SubagentStop", "UserPromptSubmit"].filter((e) =>
    (settings.hooks?.[e] ?? []).some((g) => g.hooks.some((h) => h.asyncRewake !== true)),
  );
  assert.deepEqual(blocking, [], "the web track wires no turn-end or prompt gate");
  const pre = settings.hooks.PreToolUse ?? [];
  const files = pre.flatMap((g) => g.hooks.map((h) => /hooks\/([\w-]+\.mjs)/.exec(h.command)?.[1]));
  assert.deepEqual(files, ["block-secret-reads.mjs"], "the only PreToolUse hook on web");

  const dir = makeTempDir("nsc-fresh-");
  try {
    fs.mkdirSync(path.join(dir, ".playdreams"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".playdreams/config.json"), JSON.stringify({ engine: "web" }));
    const proto = path.join(dir, "prototypes", "space-golf");
    const calls = [
      {
        tool_name: "Write",
        tool_input: { file_path: path.join(proto, "src/main.ts"), content: "x" },
      },
      {
        tool_name: "Edit",
        tool_input: {
          file_path: path.join(proto, "src/main.ts"),
          old_string: "x",
          new_string: "y",
        },
      },
      {
        tool_name: "Bash",
        tool_input: {
          command: `node .playdreams/scripts/prototype-registry.mjs new --id space-golf`,
        },
      },
      {
        tool_name: "Bash",
        tool_input: { command: `node .playdreams/scripts/run-web-smoke.mjs --dir ${proto}` },
      },
      {
        tool_name: "Bash",
        tool_input: {
          command: `node .playdreams/scripts/run-web-capture.mjs --dir ${proto} --label menu`,
        },
      },
    ];
    for (const call of calls) {
      const matched = pre.filter((g) => new RegExp(`^(?:${g.matcher})$`).test(call.tool_name));
      for (const g of matched)
        for (const h of g.hooks) {
          const file = path.join(
            ROOT,
            ".playdreams/hooks",
            /hooks\/([\w-]+\.mjs)/.exec(h.command)[1],
          );
          const r = spawnSync(process.execPath, [file], {
            cwd: dir,
            input: JSON.stringify({ hook_event_name: "PreToolUse", cwd: dir, ...call }),
            env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
            encoding: "utf8",
            windowsHide: true,
          });
          assert.notEqual(r.status, 2, `${call.tool_name} blocked: ${r.stderr}`);
          assert.doesNotMatch(
            r.stdout,
            /"permissionDecision"\s*:\s*"deny"|"decision"\s*:\s*"block"/,
          );
        }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
