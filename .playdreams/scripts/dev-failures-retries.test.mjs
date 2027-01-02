// 4.4: one DURABLE implementer-retry counter per feature, separate from the review/visual fix budget
// (scope-state fixAttempts) because their reset rules differ: a green task resets the failure streak,
// a resetFixBudget/new feature start resets fixAttempts — neither touches lifetime retries.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bump, count, reset, retries, retry } from "./dev-failures.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { initState, loadState, saveState, setFeatureStatus } from "./scope-state.mjs";
import { resetFixBudget } from "./scope-state-fix-budget.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "dev-failures.mjs");

function scratch() {
  const dir = makeTempDir("dev-retries-");
  return {
    dir,
    file: join(dir, "dev-failures.json"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

// Each CLI call is a fresh process — exactly what a session restart or compaction looks like.
const cli = (...args) =>
  JSON.parse(
    execFileSync(process.execPath, [CLI, ...args], { encoding: "utf8", windowsHide: true }),
  );

test("the retry count survives a restart (separate processes, same ledger)", () => {
  const s = scratch();
  try {
    cli("retry", "F1", "--file", s.file, "--reason", "GUT red");
    cli("bump", "F1", "--file", s.file); // a streak failure also counts one retry
    cli("reset", "F1", "--file", s.file); // green: the streak resets...
    const after = cli("retries", "F1", "--file", s.file);
    assert.deepEqual(after, { featureId: "F1", retries: 2 }); // ...lifetime retries do not
    assert.equal(cli("count", "F1", "--file", s.file).count, 0);
  } finally {
    s.cleanup();
  }
});

test("resetting the review fix budget leaves the retry count unchanged", () => {
  const s = scratch();
  try {
    const statePath = join(s.dir, "scope-state.json");
    const now = () => "t";
    let st = initState({}, now);
    st.feature = { id: "F1", title: "Jump", status: "planned" };
    st = setFeatureStatus(setFeatureStatus(st, "built", now), "reviewed", now);
    st = setFeatureStatus(st, "fixed", now);
    retry("F1", { file: s.file });
    retry("F1", { file: s.file });
    saveState(st, statePath);

    const reloaded = loadState(statePath);
    assert.equal(reloaded.feature.fixAttempts, 1);
    const cleared = resetFixBudget(reloaded, now);
    saveState(cleared, statePath);

    assert.equal(loadState(statePath).feature.fixAttempts, 0);
    assert.equal(retries("F1", { file: s.file }).retries, 2);
  } finally {
    s.cleanup();
  }
});

test("bump --feature counts the retry on a different feature; retry leaves streaks alone", () => {
  const s = scratch();
  try {
    bump("1-1-grid", { file: s.file, feature: "F9" });
    retry("1-1-grid", { file: s.file });
    assert.equal(count("1-1-grid", { file: s.file }).count, 1);
    assert.equal(retries("F9", { file: s.file }).retries, 1);
    assert.equal(retries("1-1-grid", { file: s.file }).retries, 1);
    reset("1-1-grid", { file: s.file });
    assert.equal(retries("F9", { file: s.file }).retries, 1);
  } finally {
    s.cleanup();
  }
});
