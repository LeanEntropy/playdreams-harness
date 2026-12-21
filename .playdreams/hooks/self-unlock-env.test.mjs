// The owner's .env / .env.local now carry settings that RAISE (spend limits, the fix budget, the
// template-scan skip), so the agent may not write them: self-unlock-guard denies a write tool or a
// shell write targeting them, through the real dispatcher too; .env.example stays writable. And the
// template-scan gate honours the owner's PLAYDREAMS_TEMPLATE_SCAN=skip, recording it as theirs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dispatch } from "./pretool-dispatch.mjs";
import { decide, ENV_REASON, isOwnerEnvPath, REASON } from "./self-unlock-guard.mjs";
import { decide as scanGate } from "./template-scan-gate.mjs";

const write = (tool, file_path) => ({ tool_name: tool, tool_input: { file_path, content: "X=1" } });
const shell = (command, tool = "Bash") => ({ tool_name: tool, tool_input: { command } });

test("Write / Edit / MultiEdit / NotebookEdit of .env or .env.local are denied", () => {
  for (const tool of ["Write", "Edit", "MultiEdit", "NotebookEdit"])
    for (const p of [
      ".env",
      ".env.local",
      "C:\\game\\.env",
      "sub/dir/.ENV.local",
      ".env.",
      ".env::$DATA",
    ]) {
      const d = decide(write(tool, p));
      assert.equal(d.block, true, `${tool} ${p}`);
      assert.equal(d.reason, ENV_REASON);
    }
});

test(".env.example and other names stay writable", () => {
  for (const p of [".env.example", ".env.local.example", "notes.env.md", "env.js", ".envrc"]) {
    assert.equal(isOwnerEnvPath(p), false, p);
    assert.equal(decide(write("Write", p)).block, false, p);
  }
});

test("a shell write to .env is denied; a read-free mention and an example write pass", () => {
  for (const c of [
    "echo SPRITE_STUDIO_MAX_USD_PER_DAY=999 >> .env",
    "printf 'PLAYDREAMS_FIX_BUDGET=50' > .env.local",
    "cp other.txt .env",
    "Set-Content -Path .env -Value 'X=1'",
    `node -e "require('fs').writeFileSync('.env','X=1')"`,
  ]) {
    const tool = c.startsWith("Set-Content") ? "PowerShell" : "Bash";
    const d = decide(shell(c, tool));
    assert.equal(d.block, true, c);
    assert.equal(d.reason, ENV_REASON, c);
  }
  for (const c of [
    "echo X=1 > .env.example",
    "git commit -m 'document .env keys' -- docs/a.md",
    `node -e "import('./x.mjs').then((m) => m.f({ file_path: '.env' }))"`,
    "ls",
  ])
    assert.equal(decide(shell(c)).block, false, c);
});

test("through the real dispatcher: Write .env is denied by a protected guard", () => {
  const r = dispatch(write("Write", ".env"));
  assert.equal(r.block, true);
  assert.match(r.message, /\.env/);
});

test("the unlock reason names Studio Settings and .env before the `!` alternative", () => {
  const studio = REASON.indexOf("Art Studio Settings");
  const env = REASON.indexOf("PLAYDREAMS_FIX_BUDGET");
  const bang = REASON.indexOf("`!`");
  assert.ok(studio > 0 && env > studio && bang > env, REASON);
  assert.ok(ENV_REASON.indexOf("Art Studio Settings") < ENV_REASON.indexOf("`!`"));
});

test("template-scan gate: the owner's PLAYDREAMS_TEMPLATE_SCAN=skip lets the write through and stamps it", () => {
  const p = { tool_name: "Write", tool_input: { file_path: "scripts/main.gd" } };
  const state = () => ({ engine: { engine: "godot" }, templateScan: { status: "pending" } });
  let stamped = 0;
  const stamp = () => stamped++;
  assert.equal(
    scanGate(
      p,
      state,
      () => false,
      () => false,
      stamp,
    ).block,
    true,
  );
  assert.equal(stamped, 0);
  assert.equal(
    scanGate(
      p,
      state,
      () => false,
      () => true,
      stamp,
    ).block,
    false,
  );
  assert.equal(stamped, 1);
});
