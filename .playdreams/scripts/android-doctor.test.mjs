import assert from "node:assert/strict";
import { test } from "node:test";
import {
  emulatorProvisionPlan,
  fastlaneToolchain,
  keytoolGenArgs,
  launchTierReport,
  releaseReadiness,
} from "./android-doctor.mjs";

test("keytoolGenArgs builds the standard debug-keystore genkeypair args", () => {
  const args = keytoolGenArgs({
    dest: "C:/ks/debug.keystore",
    user: "androiddebugkey",
    pass: "android",
  });
  assert.ok(args.includes("-genkeypair"));
  assert.equal(args[args.indexOf("-keystore") + 1], '"C:/ks/debug.keystore"');
  assert.equal(args[args.indexOf("-alias") + 1], "androiddebugkey");
  assert.equal(args[args.indexOf("-storepass") + 1], "android");
  assert.equal(args[args.indexOf("-keypass") + 1], "android");
  assert.equal(args[args.indexOf("-keyalg") + 1], "RSA");
  assert.equal(args[args.indexOf("-keysize") + 1], "2048");
  assert.ok(args.includes("-dname"));
});

test("releaseReadiness reports each Play-upload piece present/absent (service-account is a PATH)", () => {
  const tools = {
    releaseKeystore: "C:/ks/upload.jks",
    jarsigner: { path: "C:/jdk/bin/jarsigner" },
  };
  const r = releaseReadiness(
    tools,
    { GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: "C:/secure/sa.json", GOOGLE_PLAY_PACKAGE_NAME: "dev.x" },
    (p) => p === "C:/secure/sa.json",
  );
  assert.equal(r.releaseKeystore, "C:/ks/upload.jks");
  assert.equal(r.jarsigner, true);
  assert.equal(r.serviceAccountJson, "C:/secure/sa.json");
  assert.equal(r.packageName, "dev.x");

  // Nothing configured → all absent; a service-account path that does not exist → null (not a false ready).
  const empty = releaseReadiness({}, {}, () => false);
  assert.equal(empty.releaseKeystore, null);
  assert.equal(empty.jarsigner, false);
  assert.equal(empty.serviceAccountJson, null);
  assert.equal(empty.packageName, null);
  assert.equal(
    releaseReadiness({}, { GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: "/nope.json" }, () => false)
      .serviceAccountJson,
    null,
    "set but missing file → null",
  );
});

test("fastlaneToolchain reports ruby/bundler/fastlane present/absent from an injected probe", () => {
  assert.deepEqual(
    fastlaneToolchain(() => true),
    { ruby: true, bundler: true, fastlane: true },
  );
  assert.deepEqual(
    fastlaneToolchain(() => false),
    {
      ruby: false,
      bundler: false,
      fastlane: false,
    },
  );
  // per-tool resolution (works the same on win32 + posix — the probe is PATH-based)
  assert.deepEqual(
    fastlaneToolchain((cmd) => cmd === "ruby"),
    {
      ruby: true,
      bundler: false,
      fastlane: false,
    },
  );
  // a throwing probe degrades to absent, never crashes the doctor
  assert.deepEqual(
    fastlaneToolchain(() => {
      throw new Error("nope");
    }),
    { ruby: false, bundler: false, fastlane: false },
  );
});

// ── Tier-1 launch readiness report + AVD provisioning recipe (WS-H) ──────────
test("launchTierReport: all four rows OK + ready verdict from a healthy detectLaunchSmoke result", () => {
  const rep = launchTierReport({
    ready: true,
    blockers: [],
    warnings: [],
    adb: { path: "C:/sdk/platform-tools/adb.exe", source: "sdk" },
    bundletool: { ok: true, source: "cache" },
    javaAvailable: true,
    deviceSerials: ["phys42"],
    gpu: [{ serial: "phys42", kind: "physical", realGpu: true }],
  });
  assert.equal(rep.ready, true);
  assert.equal(rep.rows.length, 4);
  assert.ok(rep.rows.every((r) => r.ok));
  const byLabel = Object.fromEntries(rep.rows.map((r) => [r.label, r]));
  assert.match(byLabel["bundletool + java"].detail, /cache.*java/);
  assert.match(byLabel["real-GPU device"].detail, /phys42/);
});

test("launchTierReport: each missing Tier-1 piece is [X] with a remedy hint", () => {
  const rep = launchTierReport({
    ready: false,
    blockers: ["adb", "device", "bundletool", "real-GPU"],
    warnings: [],
    adb: null,
    bundletool: { ok: false, reason: "unverifiable" },
    javaAvailable: false,
    deviceSerials: [],
    gpu: [],
  });
  assert.equal(rep.ready, false);
  assert.ok(rep.rows.every((r) => !r.ok));
  // every failing row carries a non-empty remedy hint (detect-and-suggest)
  assert.ok(rep.rows.every((r) => r.detail && r.detail.length > 0));
  const byLabel = Object.fromEntries(rep.rows.map((r) => [r.label, r]));
  assert.match(byLabel["bundletool + java"].detail, /unverifiable|BUNDLETOOL_JAR/);
  assert.match(byLabel["real-GPU device"].detail, /-gpu host|physical/);
});

test("launchTierReport: bundletool jar present but java missing → row is [X], not [V]", () => {
  const rep = launchTierReport({
    ready: false,
    blockers: ["java"],
    warnings: [],
    adb: { path: "adb", source: "path" },
    bundletool: { ok: true, source: "env" },
    javaAvailable: false,
    deviceSerials: ["phys42"],
    gpu: [{ serial: "phys42", kind: "physical", realGpu: true }],
  });
  const byLabel = Object.fromEntries(rep.rows.map((r) => [r.label, r]));
  assert.equal(byLabel["bundletool + java"].ok, false);
  assert.match(byLabel["bundletool + java"].detail, /java missing/);
});

test("emulatorProvisionPlan: 3-step sdkmanager→avdmanager→emulator recipe, SDK-pathed, suggest-only", () => {
  const plan = emulatorProvisionPlan("C:/sdk", { platform: "win32" });
  assert.equal(plan.steps.length, 3);
  assert.match(plan.steps[0], /sdkmanager/);
  assert.match(plan.steps[1], /avdmanager.*create avd/);
  assert.ok(plan.steps[2].includes("-gpu host"));
  assert.ok(plan.steps[2].includes("-avd"));
  // vendor-neutral: built from the provided SDK path, no hardcoded machine path
  assert.match(
    plan.steps[0].replaceAll("\\", "/"),
    /C:\/sdk\/cmdline-tools\/latest\/bin\/sdkmanager/,
  );
  // platform-aware & host-independent: linux variant uses posix paths + no .bat/.exe suffixes
  const posix = emulatorProvisionPlan("/opt/sdk", { platform: "linux" });
  assert.ok(posix.steps[2].includes("/opt/sdk/emulator/emulator"));
  assert.ok(!posix.steps[0].includes(".bat"));
  // no SDK → bare tool names (still a valid suggestion, never a crash)
  const bare = emulatorProvisionPlan(null, { platform: "linux" });
  assert.match(bare.steps[0], /^sdkmanager /);
});

test("readiness messages name the file a key belongs in (publisher vs project)", async () => {
  const { missingKeyMessage } = await import("./lib/env-keys.mjs");
  const src = (await import("node:fs")).readFileSync(
    new URL("./android-doctor.mjs", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(src, /in \.env; grant it access|PACKAGE_NAME in \.env/);
  assert.match(
    missingKeyMessage("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON", {
      root: "/p",
      publisherFile: "/srv/s/.env.publisher",
    }),
    /PUBLISHER key/,
  );
  assert.match(
    missingKeyMessage("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON", { root: "/p" }),
    /add it to .*\.env/,
  );
  assert.match(missingKeyMessage("GOOGLE_PLAY_PACKAGE_NAME", { root: "/p" }), /add it to .*\.env/);
});
