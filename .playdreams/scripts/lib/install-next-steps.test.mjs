import assert from "node:assert/strict";
import { test } from "node:test";
import { existingGameNextStep, isGitRepo, nextStepLines } from "./install-next-steps.mjs";
import { NO_TRIAL_LINE, TRIAL_LINE } from "./install-sign-in.mjs";

const text = (o) => nextStepLines(o).join("\n");

test("no sign-in step: one trial line, and --no-trial says the services stay off", () => {
  for (const status of ["trial", "dry-run", undefined]) {
    const t = text({ engine: "godot", trial: status ? { status } : undefined });
    assert.ok(t.includes(`[install] ${TRIAL_LINE}`));
    assert.doesNotMatch(
      t,
      /Sign in to PlayDreams|REQUIRED: sign|github-username|pd-key\.mjs login/,
    );
    assert.match(t, /1\. Restart Claude Code/, "the first step is the restart");
  }
  const off = text({ engine: "godot", trial: { status: "no-trial" } });
  assert.ok(off.includes(`[install] ${NO_TRIAL_LINE}`));
  assert.ok(!off.includes(TRIAL_LINE));
});

test("every install names the two first steps: the Keys page and the Art Studio", () => {
  for (const o of [
    { engine: "godot" },
    { engine: "unity" },
    { engine: "web" },
    { engine: "godot", existingGame: true },
    { profile: "art" },
  ]) {
    const t = text(o);
    assert.match(
      t,
      /\d\. Add your keys[\s\S]*type: \/playdreams-keys[\s\S]*or edit \.env directly/,
    );
    assert.match(
      t,
      /\d\. Open the Art Studio alongside your session[\s\S]*type: \/art-studio, or tell Claude "start the art studio"/,
    );
    assert.match(t, /Jen's own session/);
  }
});

test("git init appears only outside a git repository", () => {
  assert.match(
    text({ engine: "web", gitRepo: false }),
    /Make this folder a git repository \(REQUIRED\)[\s\S]*Run: git init/,
  );
  assert.doesNotMatch(text({ engine: "web", gitRepo: true }), /git init/);
});

test("restart, then /new-game for a new project or /setup-game for an existing one", () => {
  const fresh = text({ engine: "godot" });
  assert.match(fresh, /Restart Claude Code in this folder \(REQUIRED\)/);
  assert.match(fresh, /type: \/new-game/);
  assert.match(text({ engine: "godot", existingGame: true }), /type: \/setup-game/);
});

test("external tools are explained per engine, with how to install them later", () => {
  const godot = text({ engine: "godot", tools: { ran: false } });
  assert.match(godot, /helper tools from other developers \("external tools"\)/);
  assert.match(godot, /context7: looks up current documentation/);
  assert.match(
    godot,
    /GoPeak: connects Claude to a running Godot editor.*off until you set "editorBridge": "gopeak"/,
  );
  assert.match(godot, /node \.playdreams\/scripts\/tool-currency\.mjs install/);
  assert.match(godot, /cd \.playdreams\/mcp-servers && npm install/);
  const web = text({ engine: "web", tools: { ran: true, ok: true } });
  assert.doesNotMatch(web, /GoPeak|Figma|npm install/);
  assert.match(web, /\[V\] Installed\./);
  assert.match(text({ engine: "unity" }), /Connect the Unity editor \(REQUIRED for Unity\)/);
});

test("the art profile: the trial line, start Claude Code, the studio; no engine tools", () => {
  const art = text({ profile: "art", trial: { status: "trial" } });
  assert.ok(art.includes(TRIAL_LINE));
  assert.match(art, /Start Claude Code in this folder \(REQUIRED\)/);
  assert.match(art, /studio-launch\.mjs/);
  assert.doesNotMatch(art, /external tools|\/new-game/);
});

test("no unexplained jargon: never a bare pd-key or hosted tools", () => {
  for (const engine of ["godot", "unity", "web"]) {
    const t = text({ engine, trial: { status: "trial" }, gitRepo: false });
    assert.doesNotMatch(t, /hosted tools|PD key|pd-key(?!\.mjs)/i);
  }
});

test("isGitRepo reads git rev-parse", () => {
  assert.equal(isGitRepo(".", { run: () => ({ status: 0, stdout: "true\n" }) }), true);
  assert.equal(isGitRepo(".", { run: () => ({ status: 128, stdout: "" }) }), false);
  assert.equal(
    isGitRepo(".", {
      run: () => {
        throw new Error("no git");
      },
    }),
    false,
  );
});

// Existing-game install plan, Task 2: every handoff names a command the engine's track ships.
test("existingGameNextStep: /setup-game where the track ships it, /civi on the web track", () => {
  for (const engine of ["godot", "unity"])
    assert.equal(existingGameNextStep(engine).command, "/setup-game", engine);
  const web = existingGameNextStep("web");
  assert.equal(web.command, "/civi");
  assert.ok(web.title && web.why, "a title and a reason for the step");
});

test("nextStepLines: an existing web game is never sent to /setup-game", () => {
  const web = text({ engine: "web", existingGame: true });
  assert.doesNotMatch(web, /setup-game/);
  assert.match(web, /type: \/civi/);
  assert.match(text({ engine: "godot", existingGame: true }), /type: \/setup-game/);
});
