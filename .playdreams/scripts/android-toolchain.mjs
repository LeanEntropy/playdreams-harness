// Shared Android toolchain resolution for headless Godot APK builds. The whole point: NO
// hardcoded machine paths in the build/preflight/doctor scripts — everything resolves from env
// first, then standard per-OS locations. Pure + injectable (existsFn) so it's unit-testable.
//
// The load-bearing insight (cost us hours): Godot's headless `--export-debug` does NOT read the
// editor's debug-keystore settings, and without a JDK it silently exports an UNSIGNED apk. So the
// reliable signing path is env vars: JAVA_HOME + GODOT_ANDROID_KEYSTORE_DEBUG_{PATH,USER,PASSWORD}.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

function safeReaddir(d, existsFn) {
  try {
    return existsFn(d) ? readdirSync(d) : [];
  } catch {
    return [];
  }
}

// A JDK dir (one whose bin/ exists). Order: JAVA_HOME → Android Studio's bundled JBR → any
// Program Files\Java\* (highest first) → macOS Android Studio JBR. Android Studio's JBR is the
// safest default — it's the JDK Godot's own Android build expects.
// The JDK places resolveJdk tries after JAVA_HOME, in order, each with its source label (the Keys
// page's path autofill shows them). Unchecked: a caller tests each for a bin/ dir.
export function jdkCandidates(existsFn = existsSync, list = (d) => safeReaddir(d, existsFn)) {
  const out = [
    { path: "C:\\Program Files\\Android\\Android Studio\\jbr", source: "Android Studio JBR" },
    { path: "C:\\Program Files\\Android\\Android Studio\\jre", source: "Android Studio JBR" },
    {
      path: "/Applications/Android Studio.app/Contents/jbr/Contents/Home",
      source: "Android Studio JBR",
    },
  ];
  const javaDir = "C:\\Program Files\\Java";
  for (const d of [...list(javaDir)].sort().reverse())
    out.push({ path: path.join(javaDir, d), source: "installed JDK" });
  return out;
}

export function resolveJdk(env = process.env, existsFn = existsSync) {
  if (env.JAVA_HOME && existsFn(path.join(env.JAVA_HOME, "bin"))) return env.JAVA_HOME;
  return jdkCandidates(existsFn).find((c) => existsFn(path.join(c.path, "bin")))?.path || null;
}

// The Android SDK root. Order: ANDROID_SDK_ROOT → ANDROID_HOME → %LOCALAPPDATA%\Android\Sdk →
// ~/Library/Android/sdk (macOS) → ~/Android/Sdk.
// The SDK places resolveSdk tries after the env vars, in order, labelled. Unchecked.
export function sdkCandidates(env = process.env, home = homedir()) {
  return [
    env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "Android", "Sdk") : null,
    path.join(home, "AppData", "Local", "Android", "Sdk"),
    path.join(home, "Library", "Android", "sdk"),
    path.join(home, "Android", "Sdk"),
  ]
    .filter(Boolean)
    .map((p) => ({ path: p, source: "Android Studio default" }));
}

export function resolveSdk(env = process.env, existsFn = existsSync) {
  for (const v of [env.ANDROID_SDK_ROOT, env.ANDROID_HOME]) if (v && existsFn(v)) return v;
  return sdkCandidates(env).find((c) => existsFn(c.path))?.path || null;
}

// apksigner from the highest installed build-tools, or null. Needs a JDK to actually run.
export function findApksigner(sdk, existsFn = existsSync) {
  if (!sdk) return null;
  const bt = path.join(sdk, "build-tools");
  const ver = safeReaddir(bt, existsFn).sort().reverse()[0];
  if (!ver) return null;
  const name = process.platform === "win32" ? "apksigner.bat" : "apksigner";
  const p = path.join(bt, ver, name);
  return existsFn(p) ? { path: p, version: ver } : null;
}

/** How to start apksigner: its .jar with the JDK's java. The .bat takes no escaped argument on Windows. */
export function apksignerLaunch(
  { apksigner, jdk },
  { existsFn = existsSync, platform = process.platform } = {},
) {
  const jar = path.join(path.dirname(apksigner.path), "lib", "apksigner.jar");
  if (platform !== "win32" || !jdk || !existsFn(jar)) return [apksigner.path, []];
  return [path.join(jdk, "bin", "java.exe"), ["-jar", jar]];
}

// The debug keystore path. Order: GODOT_ANDROID_KEYSTORE_DEBUG_PATH → %APPDATA%\Godot\keystores →
// ~/.android/debug.keystore. Returns null if none exists (the doctor can generate one).
export function resolveKeystore(env = process.env, existsFn = existsSync) {
  if (env.GODOT_ANDROID_KEYSTORE_DEBUG_PATH && existsFn(env.GODOT_ANDROID_KEYSTORE_DEBUG_PATH)) {
    return env.GODOT_ANDROID_KEYSTORE_DEBUG_PATH;
  }
  return keystoreCandidates(env).find((c) => existsFn(c.path))?.path || null;
}

// The debug keystores resolveKeystore tries after the env var, in order, labelled. Unchecked.
export function keystoreCandidates(env = process.env, home = homedir()) {
  return [
    env.APPDATA
      ? {
          path: path.join(env.APPDATA, "Godot", "keystores", "debug.keystore"),
          source: "Godot default keystore",
        }
      : null,
    { path: path.join(home, ".android", "debug.keystore"), source: "Android debug keystore" },
  ].filter(Boolean);
}

// The standard debug-keystore alias/password (overridable via env). These are the well-known
// Android debug defaults — not secrets.
export function keystoreCreds(env = process.env) {
  return {
    user: env.GODOT_ANDROID_KEYSTORE_DEBUG_USER || "androiddebugkey",
    pass: env.GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD || "android",
  };
}

// The RELEASE (upload) keystore path — ONLY from the env var; there is NO default location (a
// release key is a project credential, never auto-discovered like the debug one). Returns null if
// unset/missing. Sourced from the gitignored .env: GODOT_ANDROID_KEYSTORE_RELEASE_PATH.
export function resolveReleaseKeystore(env = process.env, existsFn = existsSync) {
  const p = env.GODOT_ANDROID_KEYSTORE_RELEASE_PATH;
  return p && existsFn(p) ? p : null;
}

// The release-keystore alias/password. NO defaults (unlike debug) — a release key has no well-known
// value; empty strings mean "not configured" and callers must treat that as unsigned-release.
export function releaseKeystoreCreds(env = process.env) {
  return {
    user: env.GODOT_ANDROID_KEYSTORE_RELEASE_USER || "",
    pass: env.GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD || "",
  };
}

// jarsigner from the JDK bin, or null. Used to VERIFY a signed .aab (apksigner only handles .apk).
export function findJarsigner(jdk, existsFn = existsSync) {
  if (!jdk) return null;
  const name = process.platform === "win32" ? "jarsigner.exe" : "jarsigner";
  const p = path.join(jdk, "bin", name);
  return existsFn(p) ? { path: p } : null;
}

// Resolve everything at once. { jdk, sdk, apksigner:{path,version}|null, jarsigner, keystore, creds,
// releaseKeystore, releaseCreds }. The release fields are populated only when the .env RELEASE vars
// are set (an upload key is never auto-discovered like the debug one).
export function resolveAndroid(env = process.env, existsFn = existsSync) {
  const sdk = resolveSdk(env, existsFn);
  const jdk = resolveJdk(env, existsFn);
  return {
    jdk,
    sdk,
    apksigner: findApksigner(sdk, existsFn),
    jarsigner: findJarsigner(jdk, existsFn),
    keystore: resolveKeystore(env, existsFn),
    creds: keystoreCreds(env),
    releaseKeystore: resolveReleaseKeystore(env, existsFn),
    releaseCreds: releaseKeystoreCreds(env),
  };
}

// Build the spawn env that makes a headless Godot export SIGN the artifact: JDK on PATH + JAVA_HOME,
// SDK root, and the keystore(s) via Godot's env-var overrides. The DEBUG vars are always set (they
// carry well-known defaults and are what `--export-debug` reads). With `opts.release`, the RELEASE
// (upload) vars Godot reads on `--export-release` are ALSO injected — but only when a real release
// keystore + password are configured (never blanks), so a debug build's env is byte-for-byte
// unchanged (opts.release defaults false).
export function signingEnv(base = process.env, tools = resolveAndroid(base), opts = {}) {
  const env = { ...base };
  if (tools.jdk) {
    env.JAVA_HOME = tools.jdk;
    env.PATH = `${path.join(tools.jdk, "bin")}${path.delimiter}${base.PATH || ""}`;
  }
  if (tools.sdk) env.ANDROID_SDK_ROOT = tools.sdk;
  if (tools.keystore) env.GODOT_ANDROID_KEYSTORE_DEBUG_PATH = tools.keystore;
  env.GODOT_ANDROID_KEYSTORE_DEBUG_USER = tools.creds.user;
  env.GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD = tools.creds.pass;
  if (opts.release) {
    if (tools.releaseKeystore) env.GODOT_ANDROID_KEYSTORE_RELEASE_PATH = tools.releaseKeystore;
    if (tools.releaseCreds?.user) env.GODOT_ANDROID_KEYSTORE_RELEASE_USER = tools.releaseCreds.user;
    if (tools.releaseCreds?.pass)
      env.GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD = tools.releaseCreds.pass;
  }
  return env;
}

/** Godot refuses a keystore without its password. A debug build gets no release name at all. */
export function androidSpawnOpts({ release = false, env = process.env } = {}) {
  const RELEASE = /^GODOT_ANDROID_KEYSTORE_RELEASE_/i;
  const all = Object.entries(signingEnv(env, resolveAndroid(env), { release }));
  const keepEnv = ["GODOT_ANDROID_KEYSTORE_DEBUG_*"];
  if (release) keepEnv.push("GODOT_ANDROID_KEYSTORE_RELEASE_*");
  return { env: Object.fromEntries(all.filter(([k]) => release || !RELEASE.test(k))), keepEnv };
}
