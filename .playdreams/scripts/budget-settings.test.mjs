// budget-settings: the costLedger writer touches only costLedger (the rest of the file and its
// formatting survive), input is validated, raises are detected the way spendCaps reads the config,
// and each limit names where its value comes from.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  describeLimits,
  isBigRaise,
  raisedKeys,
  validateChanges,
  writeCostLedger,
} from "./budget-settings.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const CONFIG = `{
    "mode": "cli",
    "models": { "art-director": "opus" },
    "costLedger": { "perRunUsd": 3, "note": "kept" },
    "gameDir": "."
}
`;
function project(text = CONFIG) {
  const root = makeTempDir("budget-settings-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), text);
  return root;
}
const read = (root) => readFileSync(join(root, ".playdreams", "config.json"), "utf8");

test("writeCostLedger changes only costLedger and keeps key order, indent and newline", () => {
  const root = project();
  const { before, after } = writeCostLedger(root, { monthlyBudgetUsd: 20, perRunUsd: 2 });
  assert.deepEqual(before, { perRunUsd: 3, note: "kept" });
  assert.deepEqual(after, { perRunUsd: 2, note: "kept", monthlyBudgetUsd: 20 });
  const text = read(root);
  const cfg = JSON.parse(text);
  assert.deepEqual(Object.keys(cfg), ["mode", "models", "costLedger", "gameDir"]);
  assert.deepEqual(cfg.models, { "art-director": "opus" });
  assert.match(text, /^\{\n {4}"mode"/, "the file's four-space indent is kept");
  assert.ok(text.endsWith("}\n"));
});

test("a config without costLedger gains one; null turns a limit off", () => {
  const root = project('{\n  "mode": "cli"\n}\n');
  writeCostLedger(root, { requireApprovalAboveUsd: null });
  assert.deepEqual(JSON.parse(read(root)), {
    mode: "cli",
    costLedger: { requireApprovalAboveUsd: null },
  });
});

test("validateChanges refuses bad input", () => {
  const bad = [
    [{}, "NO_CHANGES"],
    [[], "BAD_CHANGES"],
    [{ perRunUsd: -1 }, "BAD_VALUE"],
    [{ perRunUsd: "5" }, "BAD_VALUE"],
    [{ perRunUsd: Number.NaN }, "BAD_VALUE"],
    [{ perRunUsd: 501 }, "TOO_HIGH"],
    [{ monthlyBudgetUsd: 1e9 }, "TOO_HIGH"],
    [{ perDayUsd: null }, "CANNOT_TURN_OFF"],
    [{ budget: 5 }, "UNKNOWN_LIMIT"],
  ];
  for (const [c, code] of bad)
    assert.throws(
      () => validateChanges(c),
      (e) => e.code === code && e.status === 400,
      code,
    );
  assert.deepEqual(validateChanges({ perRunUsd: 1.234, monthlyBudgetUsd: null }), {
    perRunUsd: 1.23,
    monthlyBudgetUsd: null,
  });
});

test("a refused write leaves the file byte-identical", () => {
  const root = project();
  assert.throws(() => writeCostLedger(root, { perRunUsd: -2 }));
  assert.equal(read(root), CONFIG);
});

test("the first budget raises every supplied limit, even below the defaults", () => {
  assert.deepEqual(raisedKeys({}, { perRunUsd: 1 }), ["perRunUsd"]);
  const next = {
    note: "kept",
    requireApprovalAboveUsd: 0.1,
    perRunUsd: 5,
    monthlyBudgetUsd: 5,
    perModelMonthlyUsd: { x: 2, y: 0 },
  };
  assert.deepEqual(raisedKeys({ note: "kept" }, next), [
    "requireApprovalAboveUsd",
    "perRunUsd",
    "monthlyBudgetUsd",
    "perModelMonthlyUsd.x",
    "perModelMonthlyUsd.y",
  ]);
});

test("even an empty model map sets a budget without any individual caps to compare", () => {
  assert.deepEqual(raisedKeys(undefined, { perModelMonthlyUsd: {} }), ["perModelMonthlyUsd"]);
});

test("raisedKeys compares against defaults only once a budget exists", () => {
  assert.deepEqual(raisedKeys({}, { perRunUsd: 4 }), ["perRunUsd"], "first budget enables spend");
  assert.deepEqual(
    raisedKeys({ monthlyBudgetUsd: 10 }, { monthlyBudgetUsd: 10, perRunUsd: 4 }),
    [],
  );
  assert.deepEqual(raisedKeys({}, { perRunUsd: 6 }), ["perRunUsd"]);
  assert.deepEqual(raisedKeys({ monthlyBudgetUsd: 10 }, { monthlyBudgetUsd: null }), [
    "monthlyBudgetUsd",
  ]);
  assert.deepEqual(raisedKeys({ perDayUsd: 5 }, {}), ["perDayUsd"], "deleting it restores $25");
  assert.deepEqual(raisedKeys({ perDayUsd: 30 }, { perDayUsd: null }), [], "null day = default");
  assert.equal(isBigRaise(10, 15), false);
  assert.equal(isBigRaise(10, 21), true);
  assert.equal(isBigRaise(500, 650), true);
  assert.equal(isBigRaise(1, Number.POSITIVE_INFINITY), true);
  assert.equal(isBigRaise(10, 5), false);
});

test("describeLimits names the source: config, default, or tightened by env", () => {
  const root = project();
  const rows = Object.fromEntries(
    describeLimits(root, { SPRITE_STUDIO_MAX_USD_PER_DAY: "7" }).map((r) => [r.key, r]),
  );
  assert.equal(rows.perRunUsd.source, "config");
  assert.equal(rows.perRunUsd.effective, 3);
  assert.equal(rows.monthlyBudgetUsd.source, "default");
  assert.equal(rows.perDayUsd.source, "env");
  assert.equal(rows.perDayUsd.effective, 7);
  assert.equal(rows.perDayUsd.configured, 25);
});
