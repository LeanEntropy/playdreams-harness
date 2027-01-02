import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  FORCED_TEXT,
  IDLE_MS,
  noticeText,
  pendingNotices,
  sessionStartNotice,
  stopNotice,
} from "./daily-notice.mjs";
import { readStamp, writeStamp } from "./notice-stamp.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const NOW = new Date(2026, 10, 14, 10, 0).getTime();
const TODAY = "2026-11-14";
const NO_ENV = { NO_COLOR: "1" }; // plain text; the colour tests pass an env without NO_COLOR

function rootWithCache(cache) {
  const root = makeTempDir("pd-dn-");
  const dir = join(root, ".playdreams/var/state");
  mkdirSync(dir, { recursive: true });
  if (cache) writeFileSync(join(dir, "update-check.json"), JSON.stringify(cache));
  return root;
}

const rel = (version, date, security = false) => ({ version, date, security });
const UPDATE = { latest: "1.3.0", installed: "1.2.0", behind: 2, security: false };
const plain = { update: { ...UPDATE, escalated: false }, migration: null };
const escalated = { update: { ...UPDATE, escalated: true }, migration: null };
const nothing = { update: null, migration: null };

// ---- pendingNotices ----

test("pendingNotices: three releases behind escalates", async () => {
  const root = rootWithCache({
    latest: "1.3.0",
    releases: [rel("1.3.0", "2026-11-13"), rel("1.2.1", "2026-11-10"), rel("1.2.0", "2026-11-01")],
  });
  const p = await pendingNotices(root, { now: NOW, installed: "1.1.0" });
  assert.equal(p.update.latest, "1.3.0");
  assert.equal(p.update.installed, "1.1.0");
  assert.equal(p.update.behind, 3);
  assert.equal(p.update.escalated, true);
  assert.equal(p.migration, null);
});

test("pendingNotices: two recent non-security releases do not escalate", async () => {
  const root = rootWithCache({
    latest: "1.3.0",
    releases: [rel("1.3.0", "2026-11-13"), rel("1.2.1", "2026-11-05"), rel("1.2.0", "2026-10-01")],
  });
  const p = await pendingNotices(root, { now: NOW, installed: "1.2.0" });
  assert.equal(p.update.behind, 2);
  assert.equal(p.update.security, false);
  assert.equal(p.update.escalated, false);
});

test("pendingNotices: a missed security release escalates", async () => {
  const root = rootWithCache({
    latest: "1.3.0",
    releases: [
      rel("1.3.0", "2026-11-13"),
      rel("1.2.1", "2026-11-05", true),
      rel("1.2.0", "2026-10-01"),
    ],
  });
  const p = await pendingNotices(root, { now: NOW, installed: "1.2.0" });
  assert.equal(p.update.security, true);
  assert.equal(p.update.escalated, true);
});

test("pendingNotices: oldest missed release 14 days old escalates", async () => {
  const root = rootWithCache({
    latest: "1.3.0",
    releases: [rel("1.3.0", "2026-10-31"), rel("1.2.0", "2026-10-01")],
  });
  const p = await pendingNotices(root, { now: NOW, installed: "1.2.0" });
  assert.equal(p.update.behind, 1);
  assert.equal(p.update.escalated, true);
});

test("pendingNotices: latest without releases -> behind null, not escalated", async () => {
  const root = rootWithCache({ latest: "1.3.0" });
  const p = await pendingNotices(root, { now: NOW, installed: "1.2.0" });
  assert.equal(p.update.behind, null);
  assert.equal(p.update.security, false);
  assert.equal(p.update.escalated, false);
});

test("pendingNotices: latest not newer -> update null", async () => {
  const root = rootWithCache({ latest: "1.2.0", releases: [rel("1.2.0", "2026-11-01")] });
  const p = await pendingNotices(root, { now: NOW, installed: "1.2.0" });
  assert.equal(p.update, null);
});

// ---- noticeText ----

const UPDATE_LINE =
  "[PlayDreams] Harness update available: v1.3.0 (you have v1.2.0, 2 releases behind, includes a security fix). Run /update-playdreams-harness";
const MIGRATION_LINE =
  "[PlayDreams] Harness update not finished: post-update steps for v1.2.0 have not completed. Run: node .playdreams/scripts/post-update.mjs";

test("noticeText: update only", () => {
  const p = { update: { ...UPDATE, security: true, escalated: true }, migration: null };
  assert.equal(noticeText(p), UPDATE_LINE);
});

test("noticeText: update with no count and no security", () => {
  const p = { update: { ...UPDATE, behind: null, escalated: false }, migration: null };
  assert.equal(
    noticeText(p),
    "[PlayDreams] Harness update available: v1.3.0 (you have v1.2.0). Run /update-playdreams-harness",
  );
});

test("noticeText: migration only", () => {
  assert.equal(noticeText({ update: null, migration: { version: "1.2.0" } }), MIGRATION_LINE);
});

test("noticeText: both -> two lines", () => {
  const p = {
    update: { ...UPDATE, security: true, escalated: true },
    migration: { version: "1.2.0" },
  };
  assert.equal(noticeText(p), `${UPDATE_LINE}\n${MIGRATION_LINE}`);
});

test("noticeText: neither -> null", () => {
  assert.equal(noticeText(nothing), null);
});

// ---- sessionStartNotice ----

test("sessionStartNotice: plain update shows once a day", async () => {
  const root = rootWithCache();
  const opts = { source: "startup", now: NOW, env: NO_ENV, pending: plain };
  assert.equal(await sessionStartNotice(root, opts), noticeText(plain));
  assert.equal(readStamp(root).day, TODAY);
  assert.equal(await sessionStartNotice(root, opts), null);
});

test("sessionStartNotice: escalated update shows every session", async () => {
  const root = rootWithCache();
  const opts = { source: "startup", now: NOW, env: NO_ENV, pending: escalated };
  assert.equal(await sessionStartNotice(root, opts), noticeText(escalated));
  assert.equal(
    await sessionStartNotice(root, { ...opts, source: "resume" }),
    noticeText(escalated),
  );
});

test("sessionStartNotice: compact never shows but records activity", async () => {
  const root = rootWithCache();
  const opts = { source: "compact", now: NOW, env: NO_ENV, pending: escalated };
  assert.equal(await sessionStartNotice(root, opts), null);
  assert.equal(readStamp(root).lastActivityAt, NOW);
  assert.equal(readStamp(root).day, undefined);
});

test("sessionStartNotice: migration alone while the backstop runs it -> null, no day", async () => {
  const root = rootWithCache();
  const pending = { update: null, migration: { version: "1.2.0" } };
  const opts = { source: "startup", now: NOW, env: NO_ENV, pending, migrationRunning: true };
  assert.equal(await sessionStartNotice(root, opts), null);
  assert.equal(readStamp(root).day, undefined);
});

test("sessionStartNotice: backstop running -> update line only", async () => {
  const root = rootWithCache();
  const pending = { ...plain, migration: { version: "1.2.0" } };
  const opts = { source: "startup", now: NOW, env: NO_ENV, pending, migrationRunning: true };
  const text = await sessionStartNotice(root, opts);
  assert.equal(text, noticeText(plain));
  assert.doesNotMatch(text, /not finished/);
});

test("sessionStartNotice: nothing pending -> null, no day written", async () => {
  const root = rootWithCache();
  const opts = { source: "startup", now: NOW, env: NO_ENV, pending: nothing };
  assert.equal(await sessionStartNotice(root, opts), null);
  assert.equal(readStamp(root).day, undefined);
  assert.equal(readStamp(root).lastActivityAt, NOW);
});

test("sessionStartNotice: a stamp day from the future (clock moved back) still shows", async () => {
  const root = rootWithCache();
  writeStamp(root, { day: "2026-11-15" });
  const opts = { source: "startup", now: NOW, env: NO_ENV, pending: plain };
  assert.equal(await sessionStartNotice(root, opts), noticeText(plain));
  assert.equal(readStamp(root).day, TODAY);
});

test("sessionStartNotice: forced env returns FORCED_TEXT and leaves the day alone", async () => {
  const root = rootWithCache();
  writeStamp(root, { day: TODAY });
  const opts = {
    source: "compact",
    now: NOW,
    env: { ...NO_ENV, HARNESS_NOTICE_FORCE: "1" },
    pending: nothing,
  };
  assert.equal(await sessionStartNotice(root, opts), FORCED_TEXT);
  assert.equal(readStamp(root).day, TODAY);
});

// ---- stopNotice ----

const fresh = () => rootWithCache({ checkedAt: new Date(NOW).toISOString() });
const stopOpts = (extra = {}) => ({
  now: NOW,
  env: NO_ENV,
  pending: plain,
  spawnRefresh: () => {},
  ...extra,
});

test("IDLE_MS is 30 minutes", () => {
  assert.equal(IDLE_MS, 1_800_000);
});

test("stopNotice: just under the idle threshold -> null", async () => {
  const root = fresh();
  writeStamp(root, { idleMs: 1_799_999 });
  assert.equal(await stopNotice(root, stopOpts()), null);
  assert.equal(readStamp(root).day, undefined);
  assert.equal(readStamp(root).lastActivityAt, NOW);
});

test("stopNotice: at the idle threshold -> text, day written; second Stop -> null", async () => {
  const root = fresh();
  writeStamp(root, { idleMs: 1_800_000 });
  assert.equal(await stopNotice(root, stopOpts()), noticeText(plain));
  assert.equal(readStamp(root).day, TODAY);
  assert.equal(readStamp(root).lastActivityAt, NOW);
  assert.equal(await stopNotice(root, stopOpts()), null);
});

test("stopNotice: idleMs null (first prompt ever) -> shows", async () => {
  const root = fresh();
  writeStamp(root, { idleMs: null });
  assert.equal(await stopNotice(root, stopOpts()), noticeText(plain));
});

// The first turn can end while a first install's detached finishing steps still run.
test("stopNotice: a fresh install's steps are silent while running; a failure is told, not as an update", async () => {
  const notice = async (previousVersion, stamp) => {
    const root = fresh();
    const put = (rel, v) => writeFileSync(join(root, ".playdreams", rel), JSON.stringify(v));
    put("harness-version.json", { version: "1.2.0", commit: "c2", previousVersion });
    if (stamp) put("var/state/post-steps.json", stamp);
    writeStamp(root, { idleMs: null });
    return stopNotice(root, stopOpts({ pending: undefined }));
  };
  const failed = { commit: "c2", ok: false };
  assert.equal(await notice(null), null, "still running");
  assert.equal(await notice(null, { commit: "c2", ok: true }), null, "done");
  const text = await notice(null, failed);
  assert.match(text, /setup not finished/);
  assert.match(text, /post-update\.mjs$/);
  assert.doesNotMatch(text, /harness update|post-update steps/i);
  // An updated project keeps its line, running or failed.
  assert.equal(await notice("1.1.0"), MIGRATION_LINE);
  assert.equal(await notice("1.1.0", failed), MIGRATION_LINE);
});

test("stopNotice: canShow false -> null, day not written, activity recorded", async () => {
  const root = fresh();
  writeStamp(root, { idleMs: 5_000_000 });
  assert.equal(await stopNotice(root, stopOpts({ canShow: false })), null);
  assert.equal(readStamp(root).day, undefined);
  assert.equal(readStamp(root).lastActivityAt, NOW);
});

test("stopNotice: nothing pending -> null", async () => {
  const root = fresh();
  writeStamp(root, { idleMs: 5_000_000 });
  assert.equal(await stopNotice(root, stopOpts({ pending: nothing })), null);
  assert.equal(readStamp(root).day, undefined);
});

test("stopNotice: forced env -> FORCED_TEXT, day unchanged", async () => {
  const root = fresh();
  writeStamp(root, { day: "2026-11-01", idleMs: 1 });
  const out = await stopNotice(root, stopOpts({ env: { ...NO_ENV, HARNESS_NOTICE_FORCE: "1" } }));
  assert.equal(out, FORCED_TEXT);
  assert.equal(readStamp(root).day, "2026-11-01");
});

test("stopNotice: spawns a refresh when the cache is stale, not when fresh", async () => {
  let calls = 0;
  const spawnRefresh = () => {
    calls++;
  };
  await stopNotice(rootWithCache({}), stopOpts({ spawnRefresh }));
  assert.equal(calls, 1);
  await stopNotice(fresh(), stopOpts({ spawnRefresh }));
  assert.equal(calls, 1);
});
