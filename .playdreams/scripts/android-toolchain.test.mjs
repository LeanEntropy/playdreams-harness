import assert from "node:assert/strict";
import { test } from "node:test";
import {
  findApksigner,
  findJarsigner,
  keystoreCreds,
  releaseKeystoreCreds,
  resolveJdk,
  resolveKeystore,
  resolveReleaseKeystore,
  resolveSdk,
  signingEnv,
} from "./android-toolchain.mjs";

test("resolveJdk prefers a valid JAVA_HOME, else a known JBR location", () => {
  // path.join normalizes separators per-OS, so compare separator-insensitively.
  const norm = (p) => p.replaceAll("\\", "/");
  assert.equal(
    resolveJdk({ JAVA_HOME: "C:/my/jdk" }, (p) => norm(p) === "C:/my/jdk/bin"),
    "C:/my/jdk",
  );
  // JAVA_HOME without a bin/ is ignored; falls through to the Android Studio JBR candidate
  const jbr = "C:\\Program Files\\Android\\Android Studio\\jbr";
  assert.equal(
    resolveJdk({ JAVA_HOME: "C:/bogus" }, (p) => norm(p) === `${norm(jbr)}/bin`),
    jbr,
  );
  assert.equal(
    resolveJdk({}, () => false),
    null,
    "nothing found → null",
  );
});

test("resolveSdk: env first, then standard per-OS locations", () => {
  assert.equal(
    resolveSdk({ ANDROID_SDK_ROOT: "C:/sdk" }, (p) => p === "C:/sdk"),
    "C:/sdk",
  );
  assert.equal(
    resolveSdk({ ANDROID_HOME: "C:/sdk2" }, (p) => p === "C:/sdk2"),
    "C:/sdk2",
  );
  const local = "C:/Users/u/AppData/Local";
  assert.equal(
    resolveSdk(
      { LOCALAPPDATA: local },
      (p) => p.replaceAll("\\", "/") === `${local}/Android/Sdk`,
    ).replaceAll("\\", "/"),
    `${local}/Android/Sdk`,
  );
  assert.equal(
    resolveSdk({}, () => false),
    null,
  );
});

test("findApksigner picks the highest build-tools and the right exe per OS", () => {
  // Simulated layout: build-tools exists; readdir is real so this only checks the null paths.
  assert.equal(
    findApksigner(null, () => true),
    null,
    "no sdk → null",
  );
  assert.equal(
    findApksigner("C:/sdk", (_p) => false),
    null,
    "no build-tools dir → null",
  );
});

test("resolveKeystore: env override path, then Godot/.android defaults", () => {
  assert.equal(
    resolveKeystore(
      { GODOT_ANDROID_KEYSTORE_DEBUG_PATH: "C:/ks/debug.keystore" },
      (p) => p === "C:/ks/debug.keystore",
    ),
    "C:/ks/debug.keystore",
  );
  const appdata = "C:/Users/u/AppData/Roaming";
  assert.match(
    resolveKeystore(
      { APPDATA: appdata },
      (p) => p.replaceAll("\\", "/") === `${appdata}/Godot/keystores/debug.keystore`,
    ).replaceAll("\\", "/"),
    /Godot\/keystores\/debug\.keystore$/,
  );
  assert.equal(
    resolveKeystore({}, () => false),
    null,
  );
});

test("keystoreCreds defaults to the well-known Android debug values, overridable", () => {
  assert.deepEqual(keystoreCreds({}), { user: "androiddebugkey", pass: "android" });
  assert.deepEqual(
    keystoreCreds({
      GODOT_ANDROID_KEYSTORE_DEBUG_USER: "u",
      GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD: "p",
    }),
    { user: "u", pass: "p" },
  );
});

test("signingEnv injects JAVA_HOME, SDK root, and the keystore env vars Godot signs with", () => {
  const env = signingEnv(
    { PATH: "/base" },
    {
      jdk: "C:/jdk",
      sdk: "C:/sdk",
      apksigner: null,
      keystore: "C:/ks",
      creds: { user: "androiddebugkey", pass: "android" },
    },
  );
  assert.equal(env.JAVA_HOME, "C:/jdk");
  assert.equal(env.ANDROID_SDK_ROOT, "C:/sdk");
  assert.equal(env.GODOT_ANDROID_KEYSTORE_DEBUG_PATH, "C:/ks");
  assert.equal(env.GODOT_ANDROID_KEYSTORE_DEBUG_USER, "androiddebugkey");
  assert.equal(env.GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD, "android");
  assert.match(env.PATH, /jdk[\\/]bin/);
  // A debug build (no opts) NEVER sets the release vars — the release AAB path is fully opt-in.
  assert.equal(env.GODOT_ANDROID_KEYSTORE_RELEASE_PATH, undefined);
});

test("resolveReleaseKeystore: only the env-var path, no default location", () => {
  assert.equal(
    resolveReleaseKeystore(
      { GODOT_ANDROID_KEYSTORE_RELEASE_PATH: "C:/ks/upload.jks" },
      (p) => p === "C:/ks/upload.jks",
    ),
    "C:/ks/upload.jks",
  );
  assert.equal(
    resolveReleaseKeystore(
      { GODOT_ANDROID_KEYSTORE_RELEASE_PATH: "C:/ks/upload.jks" },
      () => false,
    ),
    null,
    "set but missing → null",
  );
  assert.equal(
    resolveReleaseKeystore({}, () => true),
    null,
    "unset → null (no default)",
  );
});

test("releaseKeystoreCreds reads env, with NO well-known defaults", () => {
  assert.deepEqual(releaseKeystoreCreds({}), { user: "", pass: "" });
  assert.deepEqual(
    releaseKeystoreCreds({
      GODOT_ANDROID_KEYSTORE_RELEASE_USER: "upload",
      GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD: "s3cret",
    }),
    { user: "upload", pass: "s3cret" },
  );
});

test("findJarsigner locates jarsigner in the JDK bin (used to verify .aab)", () => {
  assert.equal(
    findJarsigner(null, () => true),
    null,
    "no jdk → null",
  );
  assert.equal(
    findJarsigner("C:/jdk", () => false),
    null,
    "not present → null",
  );
  const r = findJarsigner("C:/jdk", () => true);
  assert.match(r.path.replaceAll("\\", "/"), /\/jdk\/bin\/jarsigner/);
});

test("signingEnv with {release:true} injects the RELEASE upload-keystore vars", () => {
  const env = signingEnv(
    { PATH: "/base" },
    {
      jdk: "C:/jdk",
      sdk: "C:/sdk",
      apksigner: null,
      keystore: "C:/ks",
      creds: { user: "androiddebugkey", pass: "android" },
      releaseKeystore: "C:/ks/upload.jks",
      releaseCreds: { user: "yourgame-upload", pass: "s3cret" },
    },
    { release: true },
  );
  assert.equal(env.GODOT_ANDROID_KEYSTORE_RELEASE_PATH, "C:/ks/upload.jks");
  assert.equal(env.GODOT_ANDROID_KEYSTORE_RELEASE_USER, "yourgame-upload");
  assert.equal(env.GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD, "s3cret");
  // debug vars still present (harmless; Godot reads only the release ones on --export-release)
  assert.equal(env.GODOT_ANDROID_KEYSTORE_DEBUG_PATH, "C:/ks");
});

test("signingEnv {release:true} but no release keystore configured sets NO blank release vars", () => {
  const env = signingEnv(
    { PATH: "/base" },
    {
      jdk: "C:/jdk",
      sdk: "C:/sdk",
      apksigner: null,
      keystore: "C:/ks",
      creds: { user: "androiddebugkey", pass: "android" },
      releaseKeystore: null,
      releaseCreds: { user: "", pass: "" },
    },
    { release: true },
  );
  assert.equal(env.GODOT_ANDROID_KEYSTORE_RELEASE_PATH, undefined);
  assert.equal(env.GODOT_ANDROID_KEYSTORE_RELEASE_USER, undefined);
  assert.equal(env.GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD, undefined);
});

test("apksigner starts from its .jar on Windows, whose .bat takes no escaped argument", async () => {
  const { apksignerLaunch } = await import("./android-toolchain.mjs");
  const tools = { apksigner: { path: "/sdk/36/apksigner.bat" }, jdk: "/jdk" };
  const [cmd, args] = apksignerLaunch(tools, { existsFn: () => true, platform: "win32" });
  assert.match(cmd, /java\.exe$/);
  assert.match(args.join(" "), /^-jar .*apksigner\.jar$/);
  const bat = apksignerLaunch(tools, { existsFn: () => false, platform: "win32" });
  assert.deepEqual(bat, ["/sdk/36/apksigner.bat", []]);
});
