// The publish ledger moves out of Dani's var dir to var/release — moved, never shadowed — and the
// ownership classifier no longer names Dani for it.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { run } from "../migrations/release-ledger.mjs";
import { classifyPath } from "../ownership.mjs";
import { ledgerPath, readLedger, recordPublish } from "../publish-ledger.mjs";
import {
  LEGACY_LEDGER,
  LEGACY_SNAPSHOTS,
  migrateLegacyLedger,
  RELEASE_LEDGER,
  RELEASE_SNAPSHOTS,
} from "./release-ledger-migrate.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { POST_STEPS } from "./update-post-steps.mjs";

const ROW1 = '{"kind":"publish","id":"20260101T000000Z-play-internal","store":"play"}';
const ROW2 = '{"kind":"result","id":"20260101T000000Z-play-internal","status":"uploaded"}';

// A fixture project on the old layout: ledger + one snapshot under var/dani.
function oldProject() {
  const root = makeTempDir("pd-relmig-");
  mkdirSync(join(root, LEGACY_SNAPSHOTS, "20260101T000000Z-play-internal", "text"), {
    recursive: true,
  });
  writeFileSync(join(root, LEGACY_LEDGER), `${ROW1}\n${ROW2}\n`);
  writeFileSync(
    join(root, LEGACY_SNAPSHOTS, "20260101T000000Z-play-internal", "manifest.json"),
    "{}",
  );
  return root;
}

test("migration moves the old ledger and snapshots to var/release, content kept", () => {
  const root = oldProject();
  assert.deepEqual(
    readLedger(root).map((r) => r.kind),
    ["publish", "result"],
    "read-through before the move",
  );
  const lines = run(root);
  assert.match(lines[0], /moved 2 item/);
  assert.equal(existsSync(join(root, LEGACY_LEDGER)), false);
  assert.equal(existsSync(join(root, LEGACY_SNAPSHOTS)), false);
  assert.equal(readFileSync(join(root, RELEASE_LEDGER), "utf8"), `${ROW1}\n${ROW2}\n`);
  assert.ok(
    existsSync(join(root, RELEASE_SNAPSHOTS, "20260101T000000Z-play-internal", "manifest.json")),
  );
  assert.deepEqual(run(root), [], "idempotent: a second run moves nothing");
});

test("both ledgers present: legacy rows first, then the new rows it lacks; nothing overwritten", () => {
  const root = oldProject();
  recordPublish({ root, store: "play", track: "internal", mode: "upload", id: "new-push" });
  mkdirSync(join(root, RELEASE_SNAPSHOTS, "20260101T000000Z-play-internal"), { recursive: true });
  const r = migrateLegacyLedger(root);
  assert.equal(r.merged, true);
  const ids = readLedger(root).map((row) => row.id);
  assert.deepEqual(ids, [
    "20260101T000000Z-play-internal",
    "20260101T000000Z-play-internal",
    "new-push",
  ]);
  assert.deepEqual(r.kept, [`${LEGACY_SNAPSHOTS}/20260101T000000Z-play-internal`]);
});

test("new pushes land in var/release, and the update runs the migration", () => {
  const root = makeTempDir("pd-relmig-");
  recordPublish({ root, store: "play", track: "internal", mode: "upload" });
  assert.equal(ledgerPath(root), join(root, RELEASE_LEDGER));
  assert.ok(existsSync(join(root, RELEASE_LEDGER)));
  assert.ok(POST_STEPS.some((s) => s[0].endsWith("migrations/release-ledger.mjs")));
});

test("the ownership classifier no longer returns dani for the publish ledger", () => {
  assert.notEqual(classifyPath(RELEASE_LEDGER), "dani");
  assert.notEqual(classifyPath(`${RELEASE_SNAPSHOTS}/x/manifest.json`), "dani");
  assert.notEqual(classifyPath(`Game/${RELEASE_LEDGER}`, "Game"), "dani");
  assert.equal(
    classifyPath(".playdreams/var/dani/growth-model.json"),
    "dani",
    "her own var dir is hers",
  );
});
