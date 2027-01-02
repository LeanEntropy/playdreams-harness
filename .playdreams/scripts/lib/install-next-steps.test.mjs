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
    assert.match(t, /1\. Start Codex in this folder/, "the first step is the start");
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
  ]) {
    const t = text(o);
    assert.match(t, /\d\. Add your keys[\s\S]*type: \$playdreams-keys/);
    assert.match(t, /\d\. Open the Art Studio[\s\S]*type: \$art-studio/);
  }
});

test("git init appears only outside a git repository", () => {
  assert.match(
    text({ engine: "web", gitRepo: false }),
    /Make this folder a git repository \(REQUIRED\)[\s\S]*Run: git init/,
  );
  assert.doesNotMatch(text({ engine: "web", gitRepo: true }), /git init/);
});

test("start, then $new-game for a new project or $setup-game for an existing one", () => {
  const fresh = text({ engine: "godot" });
  assert.match(fresh, /Start Codex in this folder \(REQUIRED\)/);
  assert.match(fresh, /type: \$new-game/);
  assert.match(text({ engine: "godot", existingGame: true }), /type: \$setup-game/);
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

test("the Unity editor is connected first, only for Unity", () => {
  assert.match(text({ engine: "unity" }), /1\. Connect the Unity editor \(REQUIRED for Unity\)/);
  assert.doesNotMatch(text({ engine: "godot" }), /Unity/);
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
  assert.match(web, /type: \$civi/);
  assert.match(text({ engine: "godot", existingGame: true }), /type: \$setup-game/);
});

test("a Codex project: trust, accept the hooks, keys, start; nothing of Codex", () => {
  const t = text({ engine: "web" });
  assert.match(
    t,
    /trust[\s\S]*\/hooks[\s\S]*\$playdreams-keys[\s\S]*\$art-studio[\s\S]*\$new-game/,
  );
  assert.doesNotMatch(t, /Claude|\/art-studio|external tools/);
  assert.match(text({ engine: "web", existingGame: true }), /\$civi/);
});
