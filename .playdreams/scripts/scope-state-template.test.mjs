import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { runCli } from "./scope-state-cli.mjs";
import {
  GateError,
  initState,
  nextAction,
  stampTemplateScan,
  statusReport,
  summarizeState,
} from "./scope-state.mjs";

test("initState seeds templateScan pending", () => {
  const s = initState({}, () => "t");
  assert.equal(s.templateScan.status, "pending");
  assert.equal(s.templateScan.templateId, null);
});

test("stampTemplateScan matched records the templateId + decidedAt", () => {
  const now = () => "2026-06-15T00:00:00.000Z";
  let s = initState({}, now);
  s = stampTemplateScan(s, { status: "matched", templateId: "mahjong-solitaire" }, now);
  assert.equal(s.templateScan.status, "matched");
  assert.equal(s.templateScan.templateId, "mahjong-solitaire");
  assert.equal(s.templateScan.decidedAt, "2026-06-15T00:00:00.000Z");
  assert.equal(s.updatedAt, "2026-06-15T00:00:00.000Z");
});

test("stampTemplateScan matched without a templateId throws", () => {
  const s = initState({}, () => "t");
  assert.throws(() => stampTemplateScan(s, { status: "matched" }, () => "t"), GateError);
});

test("stampTemplateScan none clears templateId (genuine original mechanic)", () => {
  let s = initState({}, () => "t");
  s = stampTemplateScan(s, { status: "none" }, () => "t");
  assert.equal(s.templateScan.status, "none");
  assert.equal(s.templateScan.templateId, null);
});

test("stampTemplateScan skipped-by-user records notes", () => {
  let s = initState({}, () => "t");
  s = stampTemplateScan(
    s,
    { status: "skipped-by-user", notes: "wants a bespoke board engine" },
    () => "t",
  );
  assert.equal(s.templateScan.status, "skipped-by-user");
  assert.equal(s.templateScan.notes, "wants a bespoke board engine");
});

test("stampTemplateScan rejects an unknown status", () => {
  const s = initState({}, () => "t");
  assert.throws(() => stampTemplateScan(s, { status: "maybe" }, () => "t"), GateError);
});

test("stampTemplateScan is pure (does not mutate input)", () => {
  const s = initState({}, () => "t");
  const next = stampTemplateScan(s, { status: "none" }, () => "t2");
  assert.equal(s.templateScan.status, "pending");
  assert.equal(next.templateScan.status, "none");
});

test("summary + status surface the scan; nextAction nudges while pending", () => {
  const now = () => "t";
  let s = initState({ name: "Tiles" }, now);
  assert.match(summarizeState(s), /tmpl=pending/);
  assert.match(nextAction(s), /template scan PENDING/);
  s = stampTemplateScan(s, { status: "matched", templateId: "mahjong-solitaire" }, now);
  assert.match(summarizeState(s), /tmpl=matched:mahjong-solitaire/);
  assert.match(statusReport(s), /template scan: matched \(mahjong-solitaire\)/);
  assert.doesNotMatch(nextAction(s), /template scan PENDING/);
});

// ── the CLI dispatch (gap-log G17) ───────────────────────────────────────────
// match-template.mjs tells you to stamp 'none'/'skipped-by-user' when nothing fits,
// and a PreToolUse gate blocks the first .gd/.tscn until the scan is stamped — but
// the only caller of stampTemplateScan was apply-template.mjs, which hardcodes
// 'matched'. The documented "no template fits" path dead-ended at that gate.

test("stamp-template-scan CLI records 'none' and 'skipped-by-user' with notes", async () => {
  const root = makeTempDir("tmpl-cli-");
  const p = join(root, SCOPE_STATE);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(initState({ name: "T" }, () => "t")));
  const cwd = process.cwd();
  process.chdir(root);
  try {
    await runCli(["stamp-template-scan", "--status", "none"]);
    assert.equal(JSON.parse(readFileSync(p, "utf8")).templateScan.status, "none");
    await runCli([
      "stamp-template-scan",
      "--status",
      "skipped-by-user",
      "--notes",
      "wants a bespoke destruction rig",
    ]);
    const s = JSON.parse(readFileSync(p, "utf8"));
    assert.equal(s.templateScan.status, "skipped-by-user");
    assert.equal(s.templateScan.notes, "wants a bespoke destruction rig");
    assert.equal(s.templateScan.templateId, null);
  } finally {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  }
});

test("stamp-template-scan CLI refuses a bogus status and refuses 'matched'", () => {
  const cli = join(dirname(fileURLToPath(import.meta.url)), "scope-state.mjs");
  const root = makeTempDir("tmpl-cli-bad-");
  const p = join(root, SCOPE_STATE);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(initState({ name: "T" }, () => "t")));
  try {
    const bogus = spawnSync(process.execPath, [cli, "stamp-template-scan", "--status", "maybe"], {
      windowsHide: true,
      cwd: root,
      encoding: "utf8",
    });
    assert.notEqual(bogus.status, 0);
    assert.match(bogus.stderr, /Unknown template-scan status/);
    // 'matched' needs the chosen templateId, which only apply-template.mjs has.
    const matched = spawnSync(
      process.execPath,
      [cli, "stamp-template-scan", "--status", "matched"],
      { windowsHide: true, cwd: root, encoding: "utf8" },
    );
    assert.notEqual(matched.status, 0);
    assert.match(matched.stderr, /apply-template\.mjs/);
    assert.equal(JSON.parse(readFileSync(p, "utf8")).templateScan.status, "pending");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
