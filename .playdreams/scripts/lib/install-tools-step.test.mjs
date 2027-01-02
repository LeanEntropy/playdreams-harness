// install-into's tools step (D1): it runs the TARGET's own `tool-currency.mjs install` after a real
// install; `--no-tools` and `--dry-run` never run it (so they never fetch); a failure never fails
// the install — it hands back the retry command.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { runToolsStep, TOOLS_CMD } from "./install-tools-step.mjs";

test("--no-tools and --dry-run never run the install (no fetch); the next step names the command", () => {
  const calls = [];
  const exec = (...a) => calls.push(a);
  for (const o of [{ noTools: true }, { dryRun: true }]) {
    const r = runToolsStep("/proj", { ...o, exec });
    assert.deepEqual([r.ran, r.next], [false, TOOLS_CMD]);
  }
  assert.equal(calls.length, 0);
});

test("a real install runs the target's tool-currency.mjs install; a failure only adds the retry line", () => {
  const calls = [];
  const ok = runToolsStep("/proj", {
    exec: (file, args, opts) => calls.push({ file, args, opts }),
  });
  assert.deepEqual([ok.ran, ok.ok, ok.next], [true, true, null]);
  assert.equal(calls[0].file, process.execPath);
  assert.deepEqual(calls[0].args, [
    join("/proj", ".playdreams", "scripts", "tool-currency.mjs"),
    "install",
    "--root",
    "/proj",
  ]);
  const bad = runToolsStep("/proj", {
    exec: () => {
      throw Object.assign(new Error("exit 2"), { status: 2 });
    },
  });
  assert.deepEqual([bad.ran, bad.ok], [true, false]);
  assert.match(bad.next, /tool-currency\.mjs install/);
});
