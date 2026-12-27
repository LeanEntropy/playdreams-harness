import assert from "node:assert/strict";
import nodeFs, { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { registryScrubNames } from "./env-keys.mjs";
import { releaseSecrets, scanFolder, scanLine, scanZip } from "./release-scan.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { zip } from "./zip-testkit.mjs";

// Assembled at run time, so no secret-shaped literal sits in the source.
const CANARY = ["fake", "canary", "release", "7f3a"].join("-");
const env = (vars) => ({ scrub: registryScrubNames(), env: vars });
const secrets = releaseSecrets(env({ OPENAI_API_KEY: CANARY }));

function folder(files) {
  const dir = makeTempDir("relscan-");
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), body);
  }
  return dir;
}

test("a secret is found in every kind of file, whatever its extension", () => {
  for (const name of [
    "data/level.bin",
    "models/ship.glb",
    "LICENSE",
    "assets/main.js",
    "a.unknown",
  ]) {
    const r = scanFolder({ dir: folder({ "index.html": "ok", [name]: `x${CANARY}y` }), secrets });
    assert.equal(r.status, "fail", name);
    assert.deepEqual(r.findings, [{ key: "OPENAI_API_KEY", file: name }]);
    assert.ok(!JSON.stringify(r).includes(CANARY), "the value itself is never reported");
  }
});

test("encoded and UTF-16 forms, a non-ASCII value and a file NAME are found too", () => {
  const b64 = Buffer.from(`k=${CANARY}`).toString("base64");
  const wide = Buffer.from(CANARY, "utf16le");
  for (const files of [{ "a.bin": b64 }, { "a.bin": wide }, { [`${CANARY}.txt`]: "x" }])
    assert.equal(scanFolder({ dir: folder(files), secrets }).status, "fail");
  const accented = ["pässwörd", "ünïque"].join("-");
  const s = releaseSecrets(env({ OPENAI_API_KEY: accented }));
  assert.equal(scanFolder({ dir: folder({ "a.bin": accented }), secrets: s }).status, "fail");
});

test("a clean folder passes and says how much of it was read", () => {
  const r = scanFolder({ dir: folder({ "index.html": "a", "x/y.bin": "b" }), secrets });
  assert.deepEqual([r.status, r.scanned, r.of], ["pass", 2, 2]);
  assert.match(scanLine(r), /scanned 2 of 2/);
});

test("zero files is a failure, not a pass", () => {
  assert.equal(scanFolder({ dir: folder({}), secrets }).status, "fail");
  assert.equal(
    scanFolder({ dir: join(makeTempDir("relscan-"), "absent"), secrets }).status,
    "fail",
  );
});

test("an unreadable folder or file is a failure that names it", () => {
  const dir = folder({ "index.html": "ok", "locked/a.bin": "x", "b.bin": "y" });
  const deny = (hit, method) => ({
    ...nodeFs,
    [method]: (p, ...rest) => {
      if (String(p).endsWith(hit)) throw Object.assign(new Error("denied"), { code: "EACCES" });
      return nodeFs[method](p, ...rest);
    },
  });
  const a = scanFolder({ dir, secrets, fs: deny("locked", "readdirSync") });
  assert.equal(a.status, "fail");
  assert.match(a.problems.join(), /locked.*EACCES/);
  const b = scanFolder({ dir, secrets, fs: deny("b.bin", "readFileSync") });
  assert.deepEqual([b.status, b.scanned, b.of], ["fail", 2, 3]);
  assert.match(b.problems.join(), /b\.bin.*EACCES/);
});

test("a link is a failure: what it points at would ship unread", () => {
  const dir = folder({ "index.html": "ok" });
  symlinkSync(folder({ "a.js": "x" }), join(dir, "linked"), "junction");
  const r = scanFolder({ dir, secrets });
  assert.equal(r.status, "fail");
  assert.match(r.problems.join(), /linked.*link/);
});

test("ZIP: every entry is read, compressed or stored; a damaged file fails", () => {
  const clean = [
    { name: "index.html", body: "ok" },
    { name: "d/", body: "", store: true },
  ];
  const ok = scanZip({ file: zip(clean), secrets });
  assert.deepEqual([ok.status, ok.scanned, ok.of], ["pass", 1, 1]);
  for (const store of [false, true]) {
    const file = zip([...clean, { name: "base/assets/x.bin", body: `..${CANARY}..`, store }]);
    const r = scanZip({ file, secrets });
    assert.deepEqual(r.findings, [{ key: "OPENAI_API_KEY", file: "base/assets/x.bin" }]);
  }
  assert.equal(scanZip({ file: zip([]), secrets }).status, "fail");
  const broken = join(makeTempDir("relzip-"), "app.apk");
  writeFileSync(broken, "not a zip");
  assert.equal(scanZip({ file: broken, secrets }).status, "fail");
});

test("no value to look for is `not verified`, and names a value that is too short", () => {
  const dir = folder({ "index.html": "ok" });
  const none = scanFolder({ dir, secrets: releaseSecrets(env({ PATH: "x" })) });
  assert.equal(none.status, "unverifiable");
  assert.match(scanLine(none), /not verified/i);
  const short = releaseSecrets(env({ OPENAI_API_KEY: "abc" }));
  assert.match(scanLine(scanFolder({ dir, secrets: short })), /OPENAI_API_KEY.*8 characters/);
});

test("every configured value of a key is sought, not only the one that wins", () => {
  const other = `${CANARY}-older`;
  const s = releaseSecrets({
    ...env({ OPENAI_API_KEY: "a-different-current-value" }),
    valuesOf: (n) => (n === "OPENAI_API_KEY" ? [{ layer: "main-project", value: other }] : []),
  });
  assert.equal(scanFolder({ dir: folder({ "a.bin": other }), secrets: s }).status, "fail");
});

test("ZIP: an entry named like a folder but holding data is read, and the total is the listing's", () => {
  const plain = { name: "index.html", body: "ok" };
  const file = zip([
    plain,
    { name: "empty/", body: "", store: true },
    { name: "x/", body: CANARY },
  ]);
  const r = scanZip({ file, secrets });
  assert.deepEqual(r.findings, [{ key: "OPENAI_API_KEY", file: "x/" }]);
  assert.deepEqual([r.status, r.scanned, r.of], ["fail", 2, 2]);
  const only = scanZip({ file: zip([{ name: "empty/", body: "", store: true }]), secrets });
  assert.equal(only.status, "fail", "nothing but empty folders is not a pass");
});
