import assert from "node:assert/strict";
import nodeFs, { readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runReview } from "./economy-review.mjs";
import { INPUT_TABLES } from "./economy-sheet.mjs";
import {
  CSV_MIME,
  FOLDER_MIME,
  planPush,
  pullWrite,
  recordPush,
  sha256,
  sheetsStatus,
} from "./economy-sheets.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ECONOMY_CSV_DIR, ECONOMY_MODEL, ECONOMY_SHEETS_MANIFEST } from "./paths.mjs";

function model() {
  return {
    version: 2,
    currencies: [{ id: "coins", kind: "soft", start: 200 }],
    faucets: [
      { id: "win-reward", currency: "coins", amount: 20, per: "level_complete" },
      { id: "daily-bonus", currency: "coins", amount: 50, per: "day" },
    ],
    drains: [
      {
        id: "booster",
        currency: "coins",
        amount: 45,
        per: "level_attempt",
        probability: 0.5,
        optional: true,
      },
    ],
    progression: { unit: "level", tiers: [{ upTo: 1000, winRate: 0.8, minutesPerAttempt: 3 }] },
    segments: [{ id: "f2p", share: 1, sessionsPerDay: 3, minutesPerSession: 8, iap: null }],
    churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
    horizonDays: 30,
  };
}

// A pushed workspace: model + a freshly exported bundle (economy-review builds the real thing).
async function setup() {
  const root = makeTempDir("econ-sheets-");
  const mPath = join(root, ECONOMY_MODEL);
  nodeFs.mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
  writeFileSync(mPath, JSON.stringify(model(), null, 2));
  await runReview({ root, exportBundle: true });
  return { root, mPath };
}

const touchNewer = (path, refPath) => {
  const t = new Date(statSync(refPath).mtimeMs + 5000);
  utimesSync(path, t, t);
};

const allFiles = () => Object.fromEntries(INPUT_TABLES.map((n) => [n, `drive-${n}`]));

test("plan-push: fresh bundle -> every input table + results extras, parentId from env", async () => {
  const { root } = await setup();
  const r = planPush({ root, env: { ECONOMY_SHEETS_PARENT_ID: "parent123" } });
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.tables.map((t) => t.name),
    INPUT_TABLES,
  );
  assert.ok(r.extras.some((e) => e.name === "results-verdict"));
  assert.equal(r.parentId, "parent123");
  assert.match(r.folderName, /^economy-model v1 \(\d{4}-\d{2}-\d{2}\)$/);
  // The mime contract the skill's create_file calls rely on.
  assert.equal(r.folderMime, FOLDER_MIME);
  assert.equal(r.csvMime, CSV_MIME);
  assert.equal(FOLDER_MIME, "application/vnd.google-apps.folder");
  assert.equal(CSV_MIME, "text/csv");
  // No env var -> Drive root.
  assert.equal(planPush({ root, env: {} }).parentId, null);
  rmSync(root, { recursive: true, force: true });
});

test("plan-push: no bundle -> regenerate hint; no model -> author hint", async () => {
  const root = makeTempDir("econ-sheets-empty-");
  assert.match(planPush({ root }).errors[0], /economy-model-generation/);
  nodeFs.mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
  writeFileSync(join(root, ECONOMY_MODEL), JSON.stringify(model()));
  const r = planPush({ root });
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /--export/);
  rmSync(root, { recursive: true, force: true });
});

test("plan-push: pending CSV edits block the push (stale tables never publish)", async () => {
  const { root, mPath } = await setup();
  const fPath = join(root, ECONOMY_CSV_DIR, "faucets.csv");
  touchNewer(fPath, mPath);
  assert.equal(planPush({ root }).ok, true, "a newer mtime alone is not an edit (I229)");
  writeFileSync(fPath, `${readFileSync(fPath, "utf8")}extra,coins,1,day,,\r\n`);
  const r = planPush({ root });
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /pending edits/);
  rmSync(root, { recursive: true, force: true });
});

test("record-push + status: manifest stamped; drift flips when a local CSV changes", async () => {
  const { root } = await setup();
  const r = recordPush({
    root,
    folderId: "folder-1",
    folderName: "economy-model v1",
    files: allFiles(),
    extras: { "results-verdict": "drive-rv" },
  });
  assert.equal(r.ok, true);
  assert.ok(nodeFs.existsSync(join(root, ECONOMY_SHEETS_MANIFEST)));
  const s = sheetsStatus({ root });
  assert.equal(s.pushed, true);
  assert.equal(s.folderId, "folder-1");
  assert.ok(s.tables.every((t) => t.drift === "clean"));
  assert.equal(s.tables.find((t) => t.name === "currencies").fileId, "drive-currencies");
  const cPath = join(root, ECONOMY_CSV_DIR, "currencies.csv");
  writeFileSync(cPath, readFileSync(cPath, "utf8").replace("200", "999"));
  assert.equal(
    sheetsStatus({ root }).tables.find((t) => t.name === "currencies").drift,
    "local-changed",
  );
  rmSync(root, { recursive: true, force: true });
});

test("record-push: a missing table file id (or folder id) is an error", async () => {
  const { root } = await setup();
  const files = allFiles();
  delete files.drains;
  const r = recordPush({ root, folderId: "f", files });
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /--file drains=/);
  assert.match(recordPush({ root, files: allFiles() }).errors[0], /--folder-id/);
  assert.equal(sheetsStatus({ root }).pushed, false, "no manifest written on error");
  rmSync(root, { recursive: true, force: true });
});

test("pull-write: base64 Sheet export lands in the bundle and the importer previews the delta", async () => {
  const { root, mPath } = await setup();
  const fPath = join(root, ECONOMY_CSV_DIR, "faucets.csv");
  const edited = readFileSync(fPath, "utf8").replace("win-reward,coins,20", "win-reward,coins,35");
  const r = pullWrite({ root, table: "faucets", content: Buffer.from(edited).toString("base64") });
  assert.equal(r.ok, true);
  assert.equal(readFileSync(fPath, "utf8"), edited);
  assert.match(r.next, /economy-review/);
  // The unchanged v1 machinery takes over: pending delta, dry-run by default.
  touchNewer(fPath, mPath);
  const review = await runReview({ root });
  assert.equal(review.dryRun, true);
  assert.ok(review.messages.some((m) => m.includes("~ faucets.win-reward.amount 20 -> 35")));
  rmSync(root, { recursive: true, force: true });
});

test("pull-write: results-* and garbage content are rejected before any write", async () => {
  const { root } = await setup();
  const bad = pullWrite({ root, table: "results-verdict", content: "" });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /push-only/);
  const garbage = pullWrite({
    root,
    table: "faucets",
    content: Buffer.from("not,a,faucet\n1,2,3\n").toString("base64"),
  });
  assert.equal(garbage.ok, false);
  assert.match(garbage.errors[0], /no "id" column/);
  assert.ok(
    readFileSync(join(root, ECONOMY_CSV_DIR, "faucets.csv"), "utf8").includes("win-reward"),
  );
  rmSync(root, { recursive: true, force: true });
});

test("pull-write: local drift since the push warns before overwriting", async () => {
  const { root } = await setup();
  recordPush({ root, folderId: "f", files: allFiles() });
  const cPath = join(root, ECONOMY_CSV_DIR, "currencies.csv");
  const pushed = readFileSync(cPath, "utf8");
  writeFileSync(cPath, pushed.replace("200", "150"));
  const r = pullWrite({ root, table: "currencies", content: pushed, text: true });
  assert.equal(r.ok, true);
  assert.match(r.warnings[0], /changed locally since the push/);
  assert.equal(readFileSync(cPath, "utf8"), pushed);
  rmSync(root, { recursive: true, force: true });
});

test("pull-write: a locked target falls back to a .new.csv sibling (Excel open-handle)", async () => {
  const { root } = await setup();
  const held = join(root, ECONOMY_CSV_DIR, "segments.csv");
  const fsLike = Object.create(nodeFs);
  fsLike.writeFileSync = (p, c) => {
    if (p === held) {
      const err = new Error("EBUSY: resource busy or locked");
      err.code = "EBUSY";
      throw err;
    }
    return nodeFs.writeFileSync(p, c);
  };
  const csv = readFileSync(held, "utf8");
  const r = pullWrite({ root, fsLike, table: "segments", content: csv, text: true });
  assert.equal(r.ok, true);
  assert.equal(r.locked, true);
  assert.equal(r.path, join(root, ECONOMY_CSV_DIR, "segments.new.csv"));
  rmSync(root, { recursive: true, force: true });
});

test("sha256 is a stable content hash (the drift signal)", () => {
  assert.equal(sha256("a,b\r\n1,2\r\n"), sha256("a,b\r\n1,2\r\n"));
  assert.notEqual(sha256("a"), sha256("b"));
});
