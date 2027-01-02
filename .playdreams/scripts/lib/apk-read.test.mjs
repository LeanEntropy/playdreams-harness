// Who signed an APK, with the real apksigner and two throwaway keys: a signature that carries an older
// key is accepted by Android on older phones, so it is not "your key and nothing else".
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveJdk } from "../android-toolchain.mjs";
import { apkTools, readApkSigners } from "./apk-read.mjs";
import { spawnSync } from "./env-child.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { zip } from "./zip-testkit.mjs";

const tools = apkTools(process.env);
const skip = tools.problem || (!existsSync(tools.apksigner) && "no apksigner");
// The stand-in APK has no real manifest, so apksigner has to be told the oldest Android version.
const run = (cmd, args, env = {}) =>
  spawnSync(
    cmd,
    args.flatMap((a) => (a === "verify" ? [a, "--min-sdk-version", "24"] : [a])),
    { encoding: "utf8", env: { ...process.env, ...env } },
  );

test("a rotated signing key is refused for a release", { skip }, (t) => {
  const dir = makeTempDir("rot-");
  const PW = randomBytes(18).toString("hex");
  const must = (cmd, args) => {
    const r = run(cmd, args, { PW });
    assert.equal(r.status, 0, r.stderr);
  };
  const key = (name) => {
    const store = join(dir, `${name}.jks`);
    t.after(() => rmSync(store, { force: true }));
    const args = "-genkeypair -alias k -storepass:env PW -keypass:env PW -keyalg RSA -validity 30";
    must(join(resolveJdk(process.env), "bin/keytool"), [
      ...args.split(" "),
      ...["-dname", `CN=Throwaway ${name}`, "-keystore", store],
    ]);
    return ["--ks", store, "--ks-pass", "env:PW"];
  };
  const [older, upload] = [key("older"), key("upload")];
  const apksigner = (...args) => must(tools.java, ["-jar", tools.apksigner, ...args]);
  const lineage = join(dir, "lineage");
  apksigner("rotate", "--out", lineage, "--old-signer", ...older, "--new-signer", ...upload);
  const app = zip([{ name: "AndroidManifest.xml", body: "x" }], "app.apk");
  const sign = (name, ...args) => {
    const file = join(dir, name);
    apksigner("sign", "--min-sdk-version", "24", ...args, "--out", file, app);
    return readApkSigners({ file, tools, run, only: true });
  };
  const plain = sign("plain.apk", ...upload);
  assert.deepEqual([plain.status, plain.signers.length], ["pass", 1], plain.reason);

  const both = [...older, "--next-signer", ...upload, "--lineage", lineage];
  // From Android 9 on, `verify` names only the new key: this one looked signed by it alone.
  const hidden = sign("hidden.apk", "--rotation-min-sdk-version", "28", ...both);
  assert.deepEqual(
    hidden.signers.map((s) => s.dn),
    ["CN=Throwaway upload"],
  );
  for (const r of [hidden, sign("shown.apk", ...both)]) {
    assert.equal(r.status, "fail");
    assert.match(r.reason, /older key/);
  }
});

test("without an answer about key changes a release is not passed", () => {
  const signed =
    "Verified using v2 scheme (APK Signature Scheme v2): true\nSigner #1 certificate DN: CN=A\nSigner #1 certificate SHA-256 digest: ab\n";
  const answers = (lineage) => (_cmd, args) =>
    args.includes("lineage") ? lineage : { status: 0, stdout: signed, stderr: "" };
  const ask = (lineage) =>
    readApkSigners({ file: "a.apk", tools: {}, run: answers(lineage), only: true }).status;
  assert.equal(ask({ status: 1, stdout: "", stderr: "Unable to access jarfile" }), "unverifiable");
  assert.equal(ask({ status: null, error: new Error("x") }), "unverifiable");
  const none = "The provided APK does not contain a valid lineage.";
  assert.equal(ask({ status: 1, stderr: none }), "pass");
});
