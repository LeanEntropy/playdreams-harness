import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { ledgerPath } from "../publish-ledger.mjs";
import { recordRelease } from "../release-verify-writer.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { firstRelease, knownCodes, MAX_VERSION_CODE, nextVersionCode } from "./version-code.mjs";

const MIN = 30_000_000;
const now = () => MIN * 60_000 + 59_999;
const next = (o = {}) => nextVersionCode({ offset: 0, published: 0, made: 0, now, ...o });

test("the code is the offset plus minutes since 1970, and always above an earlier build", () => {
  assert.equal(next(), MIN);
  assert.equal(next({ offset: 5 }), MIN + 5);
  assert.equal(next({ made: MIN }), MIN + 1, "two builds in one minute");
  assert.equal(next({ made: MIN - 1 }), MIN);
  const warned = [];
  const ahead = next({ made: MIN + 9000, warn: (m) => warned.push(m) });
  assert.equal(ahead, MIN + 9001, "a clock that moved back never lowers it");
  assert.match(warned.join(), /ahead of this computer's clock/);
});

test("a code is always above the published ones, and only the store's limit stops a release", () => {
  const warned = [];
  const warn = (m) => warned.push(m);
  assert.equal(next({ published: MIN, warn }), MIN + 1);
  assert.deepEqual(warned, []);
  assert.equal(next({ published: MIN + 500, warn }), MIN + 501);
  assert.match(warned.join(), /30000500, which is ahead of this computer's clock/);
  assert.equal(next({ offset: 900_000_000, made: MIN, warn }), 900_000_000 + MIN);
  assert.match(warned.at(-1), /jumps from 30000000.*can't go back/);
  assert.equal(next({ published: MIN - 1 }), MIN);
  assert.throws(() => next({ made: MAX_VERSION_CODE }), /above Google Play's limit/);
});

test("codes are known from the store ledger, the builds, the records and the confirmation", () => {
  const root = makeTempDir("codes-");
  const home = join(root, "release/my-game");
  const mobile = { appId: "com.a.b" };
  const known = () => knownCodes({ root, home, mobile });
  assert.deepEqual(known(), { published: 0, made: 0 });
  const row = (versionCode, more) => ({ kind: "publish", artifact: { versionCode }, ...more });
  const rows = [row(7), row(99, { dryRun: true }), { kind: "result" }, row(null), row("8")];
  mkdirSync(dirname(ledgerPath(root)), { recursive: true });
  writeFileSync(ledgerPath(root), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
  assert.deepEqual(known(), { published: 8, made: 0 });
  recordRelease(
    { artifactHash: "sha256:1", engine: "capacitor", packageName: "com.a.b", versionCode: 11 },
    { root },
  );
  recordRelease(
    { artifactHash: "sha256:2", engine: "capacitor", packageName: "com.other", versionCode: 500 },
    { root },
  );
  assert.equal(known().made, 11);
  for (const c of [100_000_000, 30_000_000])
    mkdirSync(join(home, `builds/android-${c}`), { recursive: true });
  assert.equal(known().made, 100_000_000);
  mobile.versionCodeLast = 100_000_005;
  assert.equal(known().made, 100_000_005);
});

test("another app in the project does not set this app's codes, and an unnamed push still counts", () => {
  const root = makeTempDir("codes-");
  const known = (appId) =>
    knownCodes({ root, home: join(root, "release/g"), mobile: { appId } }).published;
  recordRelease({ artifactHash: "sha256:b", packageName: "com.other", versionCode: 900 }, { root });
  const push = (versionCode, more = {}, sha256) =>
    JSON.stringify({ kind: "publish", artifact: { versionCode, sha256 }, ...more });
  mkdirSync(dirname(ledgerPath(root)), { recursive: true });
  const rows = [
    push(900, {}, "sha256:b"), // the app is known from its release record
    push(700, { command: "fastlane supply --package_name com.other --track internal" }),
    push(500, { command: "fastlane supply --package_name com.a.b --track internal" }),
    push(999, { store: "apple" }),
  ];
  writeFileSync(ledgerPath(root), `${rows.join("\n")}\n`);
  assert.deepEqual([known("com.a.b"), known("com.other")], [500, 900]);
  writeFileSync(ledgerPath(root), `${[...rows, push(600)].join("\n")}\n`);
  assert.equal(known("com.a.b"), 600, "an old row that names no app may be this one");
});

test("the first release says what its number and app ID commit to, and asks nothing", () => {
  const said = firstRelease({ code: MIN, appId: "com.a.b" });
  assert.match(
    said,
    /com\.a\.b.*30000000.*neither the app ID nor a lower code.*--last-version-code/,
  );
});
