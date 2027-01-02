// economy-csv-hashes: a CSV is a designer edit only when its CONTENT differs from what the last
// export wrote (I229). A git checkout bumps mtimes; it must never make a stale CSV revert the model.
import assert from "node:assert/strict";
import nodeFs, { readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { csvHash, EXPORT_HASHES, readExportHashes } from "./economy-csv-hashes.mjs";
import { runReview } from "./economy-review.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ECONOMY_CSV_DIR, ECONOMY_MODEL } from "./paths.mjs";

const model = (amount = 20) => ({
  version: 2,
  currencies: [{ id: "coins", kind: "soft", start: 200 }],
  faucets: [{ id: "win-reward", currency: "coins", amount, per: "level_complete" }],
  drains: [
    { id: "booster", currency: "coins", amount: 45, per: "level_attempt", probability: 0.5 },
  ],
  progression: { unit: "level", tiers: [{ upTo: 1000, winRate: 0.8, minutesPerAttempt: 3 }] },
  segments: [{ id: "f2p", share: 1, sessionsPerDay: 3, minutesPerSession: 8, iap: null }],
  churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
  horizonDays: 30,
});
function setup() {
  const root = makeTempDir("econ-hash-");
  nodeFs.mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
  const mPath = join(root, ECONOMY_MODEL);
  writeFileSync(mPath, JSON.stringify(model(), null, 2));
  return { root, mPath, fPath: join(root, ECONOMY_CSV_DIR, "faucets.csv") };
}
const touchNewer = (path, ref) => {
  const t = new Date(statSync(ref).mtimeMs + 5000);
  utimesSync(path, t, t);
};

test("csvHash ignores line endings and a BOM (autocrlf checkouts rewrite them)", () => {
  assert.equal(csvHash("a,b\r\n1,2\r\n"), csvHash("a,b\n1,2\n"));
  assert.equal(csvHash(`${String.fromCharCode(0xfeff)}a,b\n`), csvHash("a,b\n"));
  assert.notEqual(csvHash("a,b\n1,2\n"), csvHash("a,b\n1,3\n"));
});

test("export records a hash per input CSV", async () => {
  const { root, fPath } = setup();
  await runReview({ root, exportBundle: true });
  const h = readExportHashes(root);
  assert.equal(h.faucets, csvHash(readFileSync(fPath, "utf8")));
  assert.ok(nodeFs.existsSync(join(root, EXPORT_HASHES)));
  rmSync(root, { recursive: true, force: true });
});

test("checkout case: a stale exported CSV newer than a directly edited JSON does not revert it", async () => {
  const { root, mPath, fPath } = setup();
  await runReview({ root, exportBundle: true });
  writeFileSync(mPath, JSON.stringify(model(35), null, 2)); // Civi edits the JSON directly
  touchNewer(fPath, mPath); // a checkout rewrote the CSV after the JSON
  const r = await runReview({ root, apply: true });
  assert.equal(r.pending, false, "an unedited CSV is not a pending edit");
  assert.equal(JSON.parse(readFileSync(mPath, "utf8")).faucets[0].amount, 35);
  rmSync(root, { recursive: true, force: true });
});

test("a real CSV edit is detected whatever its mtime, and --apply absorbs it", async () => {
  const { root, mPath, fPath } = setup();
  await runReview({ root, exportBundle: true });
  writeFileSync(
    fPath,
    readFileSync(fPath, "utf8").replace("win-reward,coins,20", "win-reward,coins,40"),
  );
  const old = new Date(statSync(mPath).mtimeMs - 60000);
  utimesSync(fPath, old, old); // edited, yet OLDER than the JSON
  const r = await runReview({ root, apply: true });
  assert.equal(r.pending, true);
  assert.equal(JSON.parse(readFileSync(mPath, "utf8")).faucets[0].amount, 40);
  // Absorbed: a later direct JSON edit is not reverted by the now-applied CSV.
  writeFileSync(mPath, JSON.stringify(model(50), null, 2));
  touchNewer(fPath, mPath);
  const r2 = await runReview({ root, apply: true });
  assert.equal(r2.pending, false);
  assert.equal(JSON.parse(readFileSync(mPath, "utf8")).faucets[0].amount, 50);
  rmSync(root, { recursive: true, force: true });
});

test("no recorded hashes (a pre-feature bundle): the mtime rule still applies", async () => {
  const { root, mPath, fPath } = setup();
  await runReview({ root, exportBundle: true });
  rmSync(join(root, EXPORT_HASHES));
  writeFileSync(
    fPath,
    readFileSync(fPath, "utf8").replace("win-reward,coins,20", "win-reward,coins,40"),
  );
  touchNewer(fPath, mPath);
  const r = await runReview({ root });
  assert.equal(r.pending, true);
  rmSync(root, { recursive: true, force: true });
});
