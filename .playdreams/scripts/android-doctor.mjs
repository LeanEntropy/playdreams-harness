// Android APK build doctor. Reports whether this machine can produce a SIGNED, installable APK
// and, with --fix, generates a missing debug keystore. Pairs with export-android.mjs (which uses
// the same android-toolchain.mjs resolvers) so "doctor says ready" ⇒ "export signs".
//
//   node android-doctor.mjs            # report only
//   node android-doctor.mjs --fix      # also generate a debug keystore if none exists
import "./lib/script-run.mjs";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { keystoreCreds, resolveAndroid } from "./android-toolchain.mjs";
import { spawnSyncCmd } from "./lib/env-child.mjs";
import { missingKeyMessage } from "./lib/env-keys.mjs";
import { loadEnvOrExit, resolveEnv } from "./lib/env-layers.mjs";
import { detectLaunchSmoke } from "./preflight.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ownProj = path.resolve(here, "..", "..");

// Pure: the keytool -genkeypair args for the standard Android debug keystore.
export function keytoolGenArgs({ dest, user, pass }) {
  return [
    "-genkeypair",
    "-v",
    "-keystore",
    `"${dest}"`,
    "-storepass",
    pass,
    "-keypass",
    pass,
    "-alias",
    user,
    "-keyalg",
    "RSA",
    "-keysize",
    "2048",
    "-validity",
    "10000",
    "-dname",
    `"CN=Android Debug,O=Android,C=US"`,
  ];
}

// Pure: Google Play RELEASE-upload readiness (opt-in; separate from the debug-APK toolchain). Reports
// the pieces the signed-AAB + fastlane `supply` path needs, each present/absent — NEVER a blocker for
// the debug build. serviceAccountJson is a PATH; its existence is what matters (contents are a secret).
export function releaseReadiness(tools, env = process.env, existsFn = existsSync) {
  const sa = env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  return {
    releaseKeystore: tools.releaseKeystore || null,
    jarsigner: !!tools.jarsigner,
    serviceAccountJson: sa && existsFn(sa) ? sa : null,
    packageName: env.GOOGLE_PLAY_PACKAGE_NAME || null,
  };
}

// Default probe runner for the fastlane toolchain — PATH-based, no shell (spawnSyncCmd) — resolves ruby/
// bundler/fastlane the same way on win32 + posix. Impure; injectable in tests.
function toolProbe(cmd) {
  try {
    const r = spawnSyncCmd(cmd, ["--version"], { encoding: "utf8", timeout: 15000 });
    return r.status === 0;
  } catch {
    return false;
  }
}

// Pure: Ruby-toolchain readiness for the fastlane store-UPLOAD path (Tier 1). Each piece present/absent
// from an injected probe. INFORMATIONAL — never gates the APK/AAB build (matches the release-keystore
// caps: report, don't block). Surfaces the `ruby_missing`-style status a project sees, so it knows to
// install. Cross-platform: on macOS/Linux this path is native and smooth; Ruby-on-Windows is the finicky case.
export function fastlaneToolchain(probe = toolProbe) {
  const check = (cmd) => {
    try {
      return !!probe(cmd);
    } catch {
      return false;
    }
  };
  return { ruby: check("ruby"), bundler: check("bundle"), fastlane: check("fastlane") };
}

// Pure: fold a detectLaunchSmoke() result into the doctor's Tier-1 report rows + verdict. Each row is
// present/absent with a remedy hint (detect-and-suggest), consistent with the signed-APK/release tiers.
export function launchTierReport(ls = {}) {
  const gpu = ls.gpu || [];
  const serials = ls.deviceSerials || [];
  const bt = ls.bundletool || {};
  const realGpu = gpu.filter((g) => g.realGpu === true);
  const rows = [
    {
      ok: !!ls.adb,
      label: "adb (SDK platform-tools or PATH)",
      detail: ls.adb ? ls.adb.path : "— install SDK platform-tools, or put adb on PATH",
    },
    {
      ok: serials.length > 0,
      label: "connected device / running emulator",
      detail: serials.length
        ? serials.join(", ")
        : "— attach a device over adb (preferred), or boot an AVD with `-gpu host`",
    },
    {
      ok: !!bt.ok && !!ls.javaAvailable,
      label: "bundletool + java",
      detail: bt.ok
        ? `jar: ${bt.source || "resolved"}${ls.javaAvailable ? " + java" : " (java missing — need a JDK)"}`
        : `— ${bt.reason || "no jar"}; set BUNDLETOOL_JAR or run \`node .playdreams/scripts/bundletool.mjs resolve\``,
    },
    {
      ok: realGpu.length > 0,
      label: "real-GPU device",
      detail: realGpu.length
        ? realGpu.map((g) => `${g.serial} (${g.kind})`).join(", ")
        : "— physical device, or an AVD with `-gpu host` (software-GL/swiftshader is never valid)",
    },
  ];
  return { rows, ready: !!ls.ready, blockers: ls.blockers || [], warnings: ls.warnings || [] };
}

// Pure: the detect-and-suggest AVD provisioning recipe (sdkmanager system image → avdmanager create avd
// → emulator -gpu host). Returns the EXACT commands as strings for the user to run — vendor-neutral and
// cross-platform, so we SUGGEST, never execute, and never force a specific system image. platform-aware
// path building (path.win32/posix) makes it deterministic regardless of the host OS.
export function emulatorProvisionPlan(sdk, opts = {}) {
  const {
    platform = process.platform,
    image = "system-images;android-34;google_apis;x86_64",
    avdName = "playdreams-tier1",
  } = opts;
  const P = platform === "win32" ? path.win32 : path.posix;
  const ext = platform === "win32" ? ".bat" : "";
  const bin = (parts) => (sdk ? `"${P.join(sdk, ...parts)}"` : parts[parts.length - 1]);
  const sdkmanager = bin(["cmdline-tools", "latest", "bin", `sdkmanager${ext}`]);
  const avdmanager = bin(["cmdline-tools", "latest", "bin", `avdmanager${ext}`]);
  const emulator = bin(["emulator", platform === "win32" ? "emulator.exe" : "emulator"]);
  return {
    image,
    avdName,
    steps: [
      `${sdkmanager} "${image}"`,
      `echo no | ${avdmanager} create avd -n ${avdName} -k "${image}" --force`,
      `${emulator} -avd ${avdName} -gpu host -no-snapshot -no-boot-anim`,
    ],
  };
}

function line(ok, label, detail) {
  console.log(`  ${ok ? "[V]" : "[X]"} ${label}${detail ? "  " + detail : ""}`);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  loadEnvOrExit(ownProj); // .env ANDROID_SDK_ROOT / JAVA_HOME overrides win over the OS env
  const { publisherFile } = resolveEnv({ root: ownProj, warn: () => {} });
  const fix = process.argv.includes("--fix");
  const wantEmulator = process.argv.includes("--android-emulator");

  let tools = resolveAndroid(process.env);

  // --fix: generate the standard Android debug keystore if we have a JDK (keytool) but no keystore.
  if (fix && !tools.keystore) {
    const keytool = tools.jdk
      ? path.join(tools.jdk, "bin", process.platform === "win32" ? "keytool.exe" : "keytool")
      : null;
    if (!keytool || !existsSync(keytool)) {
      console.log(
        "[doctor] --fix: cannot generate keystore — no JDK/keytool found. Resolve the JDK first.",
      );
    } else {
      // Generate where resolveKeystore will actually find it afterward: the env override, else
      // %APPDATA%\Godot\keystores (Windows), else ~/.android/debug.keystore (the cross-platform default).
      const dest =
        process.env.GODOT_ANDROID_KEYSTORE_DEBUG_PATH ||
        (process.env.APPDATA
          ? path.join(process.env.APPDATA, "Godot", "keystores", "debug.keystore")
          : path.join(homedir(), ".android", "debug.keystore"));
      mkdirSync(path.dirname(dest), { recursive: true });
      const { user, pass } = keystoreCreds(process.env);
      console.log(`[doctor] --fix: generating debug keystore -> ${dest}`);
      const r = spawnSyncCmd(keytool, keytoolGenArgs({ dest, user, pass }), { encoding: "utf8" });
      if (r.status === 0) console.log("[doctor] keystore created.");
      else console.log("[doctor] keytool failed:\n", r.stdout || "", r.stderr || "");
      tools = resolveAndroid(process.env); // re-resolve so the report reflects the new keystore
    }
  }

  console.log("[doctor] Android signed-APK toolchain:");
  line(
    !!tools.jdk,
    "JDK (keytool/apksigner runtime)",
    tools.jdk || "— set JAVA_HOME or install Android Studio",
  );
  line(
    !!tools.sdk,
    "Android SDK",
    tools.sdk || "— install via Android Studio; or set ANDROID_SDK_ROOT",
  );
  line(
    !!tools.apksigner,
    "apksigner (build-tools)",
    tools.apksigner ? `${tools.apksigner.version}` : "— install SDK build-tools",
  );
  line(!!tools.keystore, "debug keystore", tools.keystore || "— run with --fix to generate");

  const blockers = [];
  if (!tools.jdk) blockers.push("JDK");
  if (!tools.sdk) blockers.push("SDK");
  if (!tools.apksigner) blockers.push("apksigner");
  if (!tools.keystore) blockers.push("keystore");

  if (blockers.length === 0) {
    console.log(
      "\n[doctor] READY — `node .playdreams/scripts/export-android.mjs out.apk` will produce a signed APK.",
    );
    console.log(
      "[doctor] (Editor GUI export: set Editor Settings ▸ Export ▸ Android ▸ Debug Keystore *User* = androiddebugkey;",
    );
    console.log("          the CLI path above does NOT need that and is the reliable one.)");
  } else {
    console.log(
      `\n[doctor] BLOCKED — missing: ${blockers.join(", ")}.${blockers.includes("keystore") ? " Re-run with --fix to create the keystore." : ""}`,
    );
  }

  // Google Play RELEASE upload (opt-in; informational — never gates the debug-APK exit above). These
  // are the pieces `export-android.mjs --release` (signed .aab) + `store-deploy.mjs upload` need. The
  // upload keystore + service-account are NOT auto-managed (no --fix): they are project credentials
  // you generate/link once and place in .env, gitignored (see _android-export.md / _store-deployment.md).
  const rel = releaseReadiness(tools, process.env);
  console.log("\n[doctor] Google Play RELEASE upload (opt-in — signed .aab + fastlane supply):");
  line(
    !!rel.releaseKeystore,
    "release/upload keystore",
    rel.releaseKeystore ||
      `— ${missingKeyMessage("GODOT_ANDROID_KEYSTORE_RELEASE_PATH", { root: ownProj, publisherFile })} (keytool-generated, kept OUTSIDE the repo)`,
  );
  line(
    rel.jarsigner,
    "jarsigner (verifies the .aab)",
    rel.jarsigner ? "" : "— needs a JDK (same as above)",
  );
  line(
    !!rel.serviceAccountJson,
    "Play service-account JSON",
    rel.serviceAccountJson ||
      `— ${missingKeyMessage("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON", { root: ownProj, publisherFile })}; grant it access in Play Console`,
  );
  line(
    !!rel.packageName,
    "Play package name",
    rel.packageName ||
      `— ${missingKeyMessage("GOOGLE_PLAY_PACKAGE_NAME", { root: ownProj, publisherFile })} (your app's application id)`,
  );
  if (rel.releaseKeystore && rel.jarsigner && rel.serviceAccountJson && rel.packageName)
    console.log(
      "[doctor] READY for Play upload — `export-android.mjs --release` then `store-deploy.mjs upload --store play`.",
    );
  else
    console.log(
      "[doctor] Play upload not fully configured — the missing pieces above are one-time manual setup, not a debug-APK blocker.",
    );

  // Fastlane store-upload toolchain (Tier 1 — INFORMATIONAL, never a build blocker). store-deploy.mjs
  // runs `bundle exec fastlane`; Tiers 2 (browser) / 3 (manual bundle) need none of this.
  const fl = fastlaneToolchain();
  console.log(
    "\n[doctor] Fastlane store-upload toolchain (Tier 1 — informational, never a build blocker):",
  );
  line(
    fl.ruby,
    "Ruby",
    fl.ruby
      ? ""
      : "— Windows: `winget install RubyInstallerTeam.Ruby.3.3` (or choco); macOS: `brew install rbenv`; Linux: rbenv or apt",
  );
  line(
    fl.bundler,
    "Bundler",
    fl.bundler
      ? ""
      : "— `gem install bundler` (installs the pinned fastlane from the project Gemfile.lock)",
  );
  line(
    fl.fastlane,
    "fastlane",
    fl.fastlane
      ? ""
      : "— `gem install fastlane`, or `store-deploy init` to scaffold a Gemfile then `bundle install`",
  );
  if (fl.ruby && fl.bundler && fl.fastlane)
    console.log(
      "[doctor] Fastlane path READY — `store-deploy.mjs upload` runs `bundle exec fastlane`.",
    );
  else
    console.log(
      "[doctor] Fastlane path not fully set up — install the missing pieces (see _store-deployment.md), or use Tier 2/3 (no Ruby).",
    );

  // Tier-1 launch readiness (INFORMATIONAL — never gates the debug-APK exit above). Can this box run
  // local-launch-smoke.mjs: launch the SIGNED AAB on a real GPU + assert non-blank pixels — the ONE
  // check that catches an unlaunchable/blank build (see WS-B). Detect-and-suggest: nothing is fetched
  // or booted here.
  const ls = await detectLaunchSmoke({
    env: process.env,
    adbProbeFn: (b) => toolProbe(b), // `adb version` exits 0 when adb is on PATH
    javaProbeFn: (b) => toolProbe(b), // `java --version`… (java also answers `--version` on JDK 9+)
  });
  const tier1 = launchTierReport(ls);
  console.log("\n[doctor] Tier-1 launch readiness (packaged-AAB launch + render on a real GPU):");
  for (const r of tier1.rows) line(r.ok, r.label, r.detail);
  for (const w of tier1.warnings) console.log(`  [!] ${w}`);
  if (tier1.ready)
    console.log(
      "[doctor] READY for Tier 1 — `node .playdreams/scripts/local-launch-smoke.mjs --artifact <signed.aab>` will launch + render-check the build.",
    );
  else
    console.log(
      `[doctor] Tier 1 BLOCKED — missing: ${tier1.blockers.join("; ")}. This is the ONLY check that catches an unlaunchable/blank AAB; a physical device is the preferred (fully faithful) env.`,
    );

  // Opt-in AVD provisioning recipe (--android-emulator): a fresh box with no physical device can reach
  // Tier 1a by creating an `-gpu host` AVD. DETECT-AND-SUGGEST — the harness is vendor-neutral and
  // cross-platform, so it PRINTS the exact commands for the user to run (accepting SDK licenses + a
  // hardware-accel-capable host), and never executes them or forces a specific system image.
  if (wantEmulator) {
    const sdk = tools.sdk;
    const plan = emulatorProvisionPlan(sdk, { platform: process.platform });
    console.log(
      "\n[doctor] --android-emulator: suggested `-gpu host` AVD provisioning (opt-in; run these yourself):",
    );
    if (!sdk)
      console.log(
        "  [X] No Android SDK resolved — install it (Android Studio, or `sdkmanager`) and set ANDROID_SDK_ROOT first; paths below are bare tool names.",
      );
    console.log(`  1. install a system image:   ${plan.steps[0]}`);
    console.log(`  2. create the AVD:           ${plan.steps[1]}`);
    console.log(`  3. boot it on the host GPU:  ${plan.steps[2]}`);
    console.log(
      "  note: `-gpu host` needs host GPU/virtualization (WHPX/HAXM on Windows, KVM on Linux, HVF on macOS); a software-GL AVD is NEVER a valid Tier-1 env. Pick any image you prefer — this is a suggestion, not a mandate.",
    );
  } else if (!tier1.ready) {
    console.log(
      "[doctor] tip: `node .playdreams/scripts/android-doctor.mjs --android-emulator` prints an opt-in `-gpu host` AVD setup recipe.",
    );
  }

  process.exit(blockers.length === 0 ? 0 : 1);
}
