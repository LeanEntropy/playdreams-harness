import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import fs, {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { signDoc } from "./compat-sign.mjs";
import {
  buildManifest,
  buildManifestDoc,
  MANIFEST_FIELDS,
  MANIFEST_ID_RE,
  manifestId,
  manifestPath,
  readManifest,
  uploadOperation,
  verifyReleaseTree,
  writeManifest,
} from "./release-manifest.mjs";
import { accountIdentity, uploadManifestFields } from "./release-upload.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import * as updateRelease from "./update-release.mjs";

// Secret-shaped fixtures are assembled at runtime so the source never holds a full token match
// (GitHub push protection blocks the public export on one). The runtime value is unchanged.
const fake = (...parts) => parts.join("");

const release = ".playdreams/release-manifest.json";
function distribution() {
  const root = makeTempDir("pd-release-");
  mkdirSync(join(root, ".playdreams"));
  const files = ["z", "a"];
  writeFileSync(join(root, "z"), "hello\r\n");
  writeFileSync(join(root, "a"), Buffer.from([0, 255]));
  const doc = buildManifestDoc(root, {
    distribution: "dev",
    version: "1.10.0",
    files: [...files, release],
  });
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const keys = new Map([["publisher", publicKey]]);
  const sign = (body = doc) => signDoc(body, { keyId: "publisher", privateKey });
  const verify = (env, opts) => {
    if (env) writeFileSync(join(root, release), JSON.stringify(env));
    return verifyReleaseTree(root, {
      keys,
      distribution: "dev",
      installedVersion: "1.9.9",
      files,
      ...opts,
    });
  };
  return { root, doc, sign, verify };
}

test("harness release hashes sorted raw bytes, excluding the envelope, and verifies", async () => {
  const { doc, sign, verify } = distribution();
  assert.deepEqual(Object.keys(doc.files), ["a", "z"]);
  assert.equal(doc.format, "pd-release-manifest/1");
  assert.equal(doc.distribution, "dev");
  assert.equal(
    doc.files.a,
    createHash("sha256")
      .update(Buffer.from([0, 255]))
      .digest("hex"),
  );
  assert.deepEqual(await verify(sign()), { ok: true, version: "1.10.0" });
  assert.equal((await verify(sign(), { installedVersion: doc.version })).ok, true);
});

test("a signed distribution must match the installed stamp, with neither missing", async () => {
  const { doc, sign, verify } = distribution();
  for (const [published, installed] of [
    ["public", "dev"],
    [undefined, "dev"],
    ["dev", undefined],
    [undefined, undefined],
  ]) {
    const env = sign({ ...doc, distribution: published });
    assert.equal((await verify(env, { distribution: installed })).code, "DISTRIBUTION_MISMATCH");
    assert.equal((await verify(env, { distribution: installed, allowUnsigned: true })).ok, true);
  }
  const tampered = sign();
  tampered.doc.distribution = "public";
  assert.equal((await verify(tampered, { distribution: "public" })).code, "BAD_SIGNATURE");
});

test("an unreadable installed version requires the override and warns about rollback", async () => {
  const { sign, verify } = distribution();
  const logs = [];
  const opts = { installedVersion: "unknown", log: (line) => logs.push(line) };
  assert.equal((await verify(sign(), opts)).code, "ROLLBACK");
  assert.equal((await verify(sign(), { ...opts, allowUnsigned: true })).ok, true);
  assert.match(logs.join("\n"), /WARNING.*rollback/i);
});

test("an unsigned checkout without a manifest stages managed files and checks templateVersion", async () => {
  const { root, verify } = distribution();
  const logs = [];
  writeFileSync(
    join(root, ".playdreams/template-manifest.json"),
    JSON.stringify({ templateVersion: "1.10.0", managed: { files: ["a"] } }),
  );
  assert.equal((await verify(null)).code, "UNSIGNED");
  const run = (fromVersion) =>
    updateRelease.verifyAndStage({
      cwd: makeTempDir("pd-installed-"),
      fetchedRoot: root,
      createStage: () => makeTempDir("pd-stage-"),
      allowUnsigned: true,
      fromVersion,
      log: (line) => logs.push(line),
      isExcludedPath: () => false,
    });
  const staged = await run("1.9.0");
  assert.equal(staged.ok, true);
  assert.equal(staged.version, "1.10.0");
  assert.notEqual(staged.sourceRoot, root);
  assert.deepEqual(readFileSync(join(staged.sourceRoot, "a")), Buffer.from([0, 255]));
  assert.match(logs[0], /WARNING.*signature/);
  assert.match(logs[1], /no release manifest: file integrity is NOT checked/);
  // The owner's override may go backwards, and says so naming both versions.
  const back = await run("1.10.1");
  assert.equal(back.ok, true);
  assert.equal(back.version, "1.10.0");
  assert.match(
    logs.join("\n"),
    /WARNING: downgrading from 1\.10\.1 to 1\.10\.0 \(--allow-unsigned\)/,
  );
});

test("a verified update refuses an older release; only the owner override downgrades", async () => {
  const { sign, verify } = distribution();
  const logs = [];
  const opts = { installedVersion: "1.11.0", log: (line) => logs.push(line) };
  const plain = await verify(sign(), opts);
  assert.equal(plain.ok, false);
  assert.equal(plain.code, "ROLLBACK");
  assert.doesNotMatch(logs.join("\n"), /downgrading/);
  const owner = await verify(sign(), { ...opts, allowUnsigned: true });
  assert.equal(owner.ok, true);
  assert.match(logs.join("\n"), /WARNING: downgrading from 1\.11\.0 to \S+ \(--allow-unsigned\)/);
});

test("a symlinked file in a managed directory fails verification even with matching bytes", async (t) => {
  const { root, doc, sign, verify } = distribution();
  const template = ".playdreams/template-manifest.json";
  writeFileSync(
    join(root, template),
    JSON.stringify({ templateVersion: doc.version, managed: { directories: ["bundle"] } }),
  );
  mkdirSync(join(root, "bundle"));
  try {
    symlinkSync(join(root, "a"), join(root, "bundle/link"), "file");
  } catch (err) {
    if (["EPERM", "EACCES", "ENOSYS", "ENOTSUP"].includes(err.code))
      return t.skip(`Cannot create file symlinks on this system: ${err.code}`);
    throw err;
  }
  const body = buildManifestDoc(root, { ...doc, files: [template] });
  body.files["bundle/link"] = doc.files.a;
  const result = await verify(sign(body), {
    files: (read, version) =>
      updateRelease.releaseFiles(root, { read, version, isExcludedPath: () => false }),
  });
  assert.equal(result.code, "HASH_MISMATCH");
  assert.match(result.reason, /bundle\/link/);
});

// More files than are read at once, each in its own folder, so a folder can become a link.
function manyFiles() {
  const base = distribution();
  const names = Array.from({ length: 40 }, (_, i) => `d${String(i).padStart(2, "0")}/f`);
  for (const name of names) {
    mkdirSync(join(base.root, name, ".."));
    writeFileSync(join(base.root, name), `stock ${name}`);
  }
  const doc = buildManifestDoc(base.root, { ...base.doc, files: names });
  const stage = makeTempDir("pd-stage-");
  const verify = (body = doc) =>
    base.verify(base.sign(body), { files: names, createStage: () => stage });
  const staged = () => names.filter((name) => existsSync(join(stage, name)));
  return { root: base.root, names, doc, stage, verify, staged };
}

test("many files: all are checked and staged; the first bad one in the list is named", async () => {
  const { root, names, doc, stage, verify, staged } = manyFiles();
  assert.equal((await verify()).ok, true);
  for (const name of names) assert.equal(readFileSync(join(stage, name), "utf8"), `stock ${name}`);

  for (const bad of [names[0], names[17], names[39]]) {
    rmSync(stage, { recursive: true, force: true });
    writeFileSync(join(root, bad), "changed");
    const result = await verify();
    assert.equal(result.code, "HASH_MISMATCH");
    assert.equal(result.reason, `SHA-256 mismatch: ${bad}`);
    assert.ok(!staged().includes(bad), "a changed file is never staged");
    writeFileSync(join(root, bad), `stock ${bad}`);
  }

  // Three faults in one batch. The changed file is large, so the others fail before it.
  rmSync(stage, { recursive: true, force: true });
  writeFileSync(join(root, names[20]), Buffer.alloc(8_000_000));
  rmSync(join(root, names[22]));
  const { [names[24]]: _, ...files } = doc.files;
  assert.equal((await verify({ ...doc, files })).reason, `SHA-256 mismatch: ${names[20]}`);
  writeFileSync(join(root, names[20]), `stock ${names[20]}`);
  rmSync(stage, { recursive: true, force: true });
  assert.match((await verify({ ...doc, files })).reason, new RegExp(`release file: ${names[22]}$`));
  writeFileSync(join(root, names[22]), `stock ${names[22]}`);
  rmSync(stage, { recursive: true, force: true });
  const missing = await verify({ ...doc, files });
  assert.deepEqual(
    [missing.code, missing.reason],
    ["NOT_LISTED", `Missing release entry: ${names[24]}`],
  );
});

test("a file swapped during the check: the checked bytes are staged, a link is refused", async (t) => {
  const { root, names, stage, verify } = manyFiles();
  const { readFile } = fs.promises;
  let swap;
  t.mock.method(fs.promises, "readFile", async (file) => {
    const bytes = await readFile(file);
    swap(file);
    return bytes;
  });
  swap = (file) => writeFileSync(file, "swapped after the read");
  assert.equal((await verify()).ok, true);
  for (const name of names) assert.equal(readFileSync(join(stage, name), "utf8"), `stock ${name}`);

  for (const name of names) writeFileSync(join(root, name), `stock ${name}`);
  rmSync(stage, { recursive: true, force: true });
  const dir = join(root, "d18");
  swap = (file) => {
    if (file !== join(dir, "f")) return;
    renameSync(dir, join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), dir, "junction");
  };
  const result = await verify();
  assert.equal(result.code, "HASH_MISMATCH");
  assert.match(result.reason, /release file: d18\/f$/);
});

test("engine-switch cannot import engine-track outside the signed inventory", async () => {
  const { root, doc, sign, verify } = distribution();
  const template = ".playdreams/template-manifest.json";
  const track = ".playdreams/scripts/engine-track.mjs";
  writeFileSync(join(root, template), JSON.stringify({ templateVersion: doc.version }));
  mkdirSync(join(root, ".playdreams/scripts"));
  writeFileSync(join(root, track), "export const applyTrack = () => {};");
  const result = await verify(sign(buildManifestDoc(root, { ...doc, files: [template] })), {
    files: (read, version) =>
      updateRelease.releaseFiles(root, { read, version, isExcludedPath: () => false }),
  });
  assert.equal(result.code, "NOT_LISTED");
  assert.ok(result.reason.includes(track));
});

for (const [code, attempt] of Object.entries({
  UNTRUSTED_KEY: ({ doc, verify }) =>
    verify(signDoc(doc, { keyId: "other", privateKey: generateKeyPairSync("ed25519").privateKey })),
  UNSIGNED: ({ verify }) => verify(null),
  HASH_MISMATCH: ({ root, sign, verify }) => {
    writeFileSync(join(root, "z"), "hello\n");
    return verify(sign());
  },
  NOT_LISTED: ({ doc, sign, verify }) => verify(sign({ ...doc, files: { z: doc.files.z } })),
  ROLLBACK: ({ sign, verify }) => verify(sign(), { installedVersion: "1.11.0" }),
  // Pinned entries that do not load fail closed; only an EMPTY key list makes signing dormant.
  NO_KEYS: ({ sign, verify }) => verify(sign(), { keys: new Map(), signing: true }),
  BAD_SIGNATURE: ({ sign, verify }) => {
    const env = sign();
    env.doc.version = "9.0.0";
    return verify(env);
  },
})) {
  test(`harness release refuses ${code}`, async () => {
    const result = await attempt(distribution());
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.ok(result.reason);
  });
}

// Signing is dormant while no key is pinned: the same trees that a pinned key refuses as
// UNSIGNED install, still hash-checked and still never backwards.
test("no pinned key: unsigned trees install, hashes and rollback still checked, no warnings", async () => {
  const { root, doc, sign, verify } = distribution();
  writeFileSync(
    join(root, ".playdreams/template-manifest.json"),
    JSON.stringify({ templateVersion: doc.version }),
  );
  const logs = [];
  const dormant = (env, opts) =>
    verify(env, { keys: new Map(), log: (line) => logs.push(line), ...opts });
  assert.deepEqual(await dormant(doc), { ok: true, version: "1.10.0" }, "plain manifest");
  assert.equal((await dormant(sign())).ok, true, "an envelope whose signature cannot be checked");
  assert.equal(
    (await dormant(sign({ ...doc, distribution: "public" }))).ok,
    true,
    "no distribution match",
  );
  assert.equal((await dormant(doc, { installedVersion: "1.11.0" })).code, "ROLLBACK");
  assert.equal((await dormant(doc, { installedVersion: "unknown" })).code, "ROLLBACK");
  assert.equal((await dormant({ ...doc, files: { z: doc.files.z } })).code, "NOT_LISTED");
  writeFileSync(join(root, "z"), "hello\n");
  assert.equal((await dormant(doc)).code, "HASH_MISMATCH");
  writeFileSync(join(root, "z"), "hello\r\n");
  rmSync(join(root, release));
  const bare = await verifyReleaseTree(root, {
    keys: new Map(),
    installedVersion: "1.9.9",
    files: [".playdreams/template-manifest.json"],
    log: (line) => logs.push(line),
  });
  assert.deepEqual(bare, { ok: true, version: "1.10.0" }, "no manifest at all");
  assert.deepEqual(logs, [], "dormant signing prints no override warnings");
});

test("pinning a key flips the same unsigned tree from accepted to UNSIGNED", async () => {
  const { doc, verify } = distribution();
  assert.equal((await verify(doc, { keys: new Map() })).ok, true);
  assert.equal((await verify(doc)).code, "UNSIGNED");
});

test("signingEnabled: only a missing file or an empty key list is dormant", () => {
  const root = makeTempDir("pd-pins-");
  mkdirSync(join(root, ".playdreams"));
  const pins = join(root, ".playdreams/update-keys.json");
  assert.equal(updateRelease.signingEnabled(root), false, "missing file");
  for (const [text, on] of [
    ['{"format":"pd-update-keys/1","keys":[]}', false],
    ['\uFEFF{"keys":[]}', false],
    ['{"keys":[{"keyId":"x","alg":"ed25519","publicKey":"not-a-key"}]}', true],
    ['{"keys":"oops"}', true],
    ["{not json", true],
  ]) {
    writeFileSync(pins, text);
    assert.equal(updateRelease.signingEnabled(root), on, text);
  }
  writeFileSync(pins, readFileSync(new URL("../../update-keys.json", import.meta.url)));
  assert.equal(
    updateRelease.signingEnabled(root),
    false,
    "the shipped pin file keeps signing dormant",
  );
});

const H = (c) => c.repeat(64);
const BASE = {
  store: "play",
  app: "com.example.game",
  account: "play-sa:0123456789abcdef",
  track: "internal",
  operation: "binary",
  binarySha256: H("a"),
  bundleSha256: H("b"),
  versionCode: 35,
  appVersion: "1.2.0",
  rollout: 0.1,
};
const CHANGED = {
  store: "apple",
  app: "com.example.other",
  account: "play-sa:ffffffffffffffff",
  track: "production",
  operation: "binary+listing",
  binarySha256: H("c"),
  bundleSha256: H("d"),
  versionCode: 36,
  appVersion: "1.2.1",
  rollout: 0.5,
  screenshots: "replace",
  locale: "de-DE",
  groups: "External A",
  changelogSha256: H("f"),
  fromTrack: "beta",
  storeInfoSha256: H("e"),
};

test("changing any manifest field changes the id; createdAt does not", () => {
  const id = manifestId(BASE);
  assert.match(id, MANIFEST_ID_RE);
  for (const k of MANIFEST_FIELDS.filter((f) => f !== "requirements")) {
    assert.ok(k in CHANGED, `the test covers ${k}`);
    assert.notEqual(manifestId({ ...BASE, [k]: CHANGED[k] }), id, `${k} is part of the id`);
  }
  const without = (requirements) =>
    manifestId({ ...BASE, operation: "release-exception", requirements });
  assert.notEqual(without("exportSmoke"), without("exportSmoke,launchSmoke"));
  assert.equal(without("b,a:failed"), without("a:failed,b"), "in any order");
  assert.throws(() => without(null), /names the checks/);
  assert.throws(() => manifestId({ ...BASE, requirements: "exportSmoke" }), /nothing else/);
  const a = buildManifest(BASE, { now: new Date("2026-01-01T00:00:00Z") });
  const b = buildManifest(BASE, { now: new Date("2026-06-01T00:00:00Z") });
  assert.equal(a.id, b.id);
  assert.equal(manifestId({ ...BASE, binarySha256: H("A") }), id, "hex case is normalized");
});

test("an unknown store or operation, or a non-sha256 hash, is refused", () => {
  assert.throws(() => manifestId({ ...BASE, store: "steam" }), /store/);
  assert.throws(() => manifestId({ ...BASE, operation: "anything" }), /operation/);
  assert.equal(
    manifestId({ ...BASE, binarySha256: `sha256:${H("a")}` }),
    manifestId(BASE),
    "the harness's own form",
  );
  assert.throws(() => manifestId({ ...BASE, binarySha256: "abc" }), /sha256/);
  assert.throws(() => manifestId({ ...BASE, binarySha256: `sha256:sha256:${H("a")}` }), /sha256/);
});

test("a written manifest cannot be edited: rewrite with other fields throws, a hand edit reads as tampered", () => {
  const root = makeTempDir("pd-relman-");
  const m = buildManifest(BASE);
  assert.equal(writeManifest(root, m).written, true);
  assert.equal(writeManifest(root, buildManifest(BASE)).written, false, "same content: idempotent");
  const forged = { ...buildManifest({ ...BASE, track: "production" }), id: m.id };
  assert.throws(() => writeManifest(root, forged), /does not match/);
  const p = manifestPath(root, m.id);
  const edited = JSON.parse(readFileSync(p, "utf8"));
  edited.fields.track = "production";
  writeFileSync(p, JSON.stringify(edited));
  const r = readManifest(root, m.id);
  assert.equal(r.ok, false);
  assert.match(r.reason, /tampered/);
  assert.throws(() => writeManifest(root, m), /immutable/, "a tampered file is never overwritten");
});

test("a manifest from before the appended fields keeps its id (approvals and attempts survive)", () => {
  // The id as computed before screenshots/locale/groups/changelogSha256 existed: 10 fields.
  const legacy = (f) => {
    const n = buildManifest(f).fields;
    const body = JSON.stringify(MANIFEST_FIELDS.slice(0, 10).map((k) => [k, n[k]]));
    return `rel_${createHash("sha256").update(body).digest("hex").slice(0, 24)}`;
  };
  assert.equal(manifestId(BASE), legacy(BASE));
  assert.notEqual(manifestId({ ...BASE, screenshots: "skip" }), legacy(BASE));
});

test("NEGATIVE: an approval for a non-destructive listing push never carries a destructive retry", () => {
  const ids = ["skip", "upload", "replace"].map((screenshots) =>
    manifestId({ ...BASE, store: "apple", operation: "listing", screenshots }),
  );
  assert.equal(new Set(ids).size, 3, "skip, upload and replace are three operations");
  assert.throws(() => manifestId({ ...BASE, screenshots: "delete-all" }), /screenshots/);
  assert.equal(
    manifestId({ ...BASE, groups: "B, A,A" }),
    manifestId({ ...BASE, groups: "A,B" }),
    "groups are a set",
  );
  assert.notEqual(manifestId({ ...BASE, groups: "A" }), manifestId({ ...BASE, groups: "A,B" }));
  assert.notEqual(
    manifestId({ ...BASE, locale: "en-US" }),
    manifestId({ ...BASE, locale: "de-DE" }),
  );
});

test("uploadManifestFields binds the Apple listing push's screenshot policy as deliver runs it", () => {
  const { root } = listingProject();
  const env = { APPLE_APP_BUNDLE_ID: "com.example.game" };
  const at = (o) =>
    uploadManifestFields({
      args: { store: "apple", metadataRoot: root, publishMetadata: true, appVersion: "1.0", ...o },
      plan: { mode: "apple", ok: true, opts: {} },
      spec: SPEC,
      env,
      snapshotFn: () => ({ ok: true, treeHash: H("9") }),
    }).screenshots;
  assert.equal(at({}), "upload");
  assert.equal(at({ skipScreenshots: true }), "skip");
  assert.equal(at({ overwriteScreenshots: true }), "replace");
  assert.equal(at({ skipScreenshots: true, overwriteScreenshots: true }), "skip", "deliver skips");
  assert.equal(at({ publishMetadata: false }), null, "no listing push, no screenshots");
});

test("readManifest refuses a missing file and a malformed id", () => {
  const root = makeTempDir("pd-relman-");
  assert.equal(readManifest(root, "rel_000000000000000000000000").ok, false);
  assert.equal(readManifest(root, "../x").ok, false);
});

test("uploadOperation names what an upload does", () => {
  const op = (o) => uploadOperation({ store: "play", mode: "upload", ...o });
  assert.equal(op({}), "binary");
  assert.equal(op({ publishMetadata: true }), "binary+listing");
  assert.equal(op({ mode: "promote" }), "promote");
  assert.equal(op({ releaseNotesOnly: true }), "notes");
  const ap = (o) => uploadOperation({ store: "apple", mode: "apple", ...o });
  assert.equal(ap({ publishMetadata: true }), "listing");
  assert.equal(ap({ publishMetadata: true, submit: true }), "listing+submit");
  assert.equal(ap({ hasBinary: true }), "binary");
  assert.equal(ap({ testflight: true, hasBinary: true }), "testflight");
});

function listingProject() {
  const root = makeTempDir("pd-relup-");
  const loc = join(root, "fastlane/metadata/android/en-US");
  mkdirSync(loc, { recursive: true });
  writeFileSync(join(loc, "title.txt"), "My Game");
  return { root, loc };
}
const SPEC = { metadataDir: "fastlane/metadata/android" };

test("uploadManifestFields: the listing bundle counts only when the push sends listing bytes", () => {
  const { root, loc } = listingProject();
  const plan = { mode: "upload", ok: true, opts: { aab: join(root, "app.aab") }, verify: {} };
  const env = { GOOGLE_PLAY_PACKAGE_NAME: "com.example.game" };
  const hashFn = () => H("e");
  const args = { store: "play", track: "internal", metadataRoot: root, rollout: null };
  const binary = uploadManifestFields({ args, plan, spec: SPEC, env, hashFn });
  assert.equal(binary.operation, "binary");
  assert.equal(binary.bundleSha256, null);
  assert.equal(binary.binarySha256, H("e"));
  const withListing = { ...args, publishMetadata: true };
  const a = uploadManifestFields({ args: withListing, plan, spec: SPEC, env, hashFn });
  assert.match(a.bundleSha256, /^[0-9a-f]{64}$/);
  writeFileSync(join(loc, "title.txt"), "My Game — edited");
  const b = uploadManifestFields({ args: withListing, plan, spec: SPEC, env, hashFn });
  assert.notEqual(manifestId(a), manifestId(b), "an edited listing is a different manifest");
});

test("accountIdentity never returns key material", () => {
  const root = makeTempDir("pd-relacct-");
  const key = join(root, "sa.json");
  writeFileSync(key, fake('{"private_key":"-----BEGIN PRIVATE ', 'KEY-----SECRETSECRET"}'));
  const id = accountIdentity("play", { GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: key });
  assert.match(id, /^play-sa:[0-9a-f]{16}$/);
  assert.doesNotMatch(id, /SECRET/);
  assert.equal(
    accountIdentity("apple", { APPLE_ASC_ISSUER_ID: "iss", APPLE_ASC_KEY_ID: "K1" }),
    "asc:iss/K1",
  );
  assert.equal(accountIdentity("play", {}), null);
});
