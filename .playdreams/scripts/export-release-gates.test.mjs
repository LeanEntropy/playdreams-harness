// End to end through runReleaseGates: billing is derived ONCE under the plugin-agnostic rule and BOTH
// the manifest gate and the package audit act on it — a non-godot-iap billing plugin is required, and
// a flag-on build (billing plugin disabled, IAP still switched on) blocks in both gates.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { auditPackage } from "./audit-package.mjs";
import { runReleaseGates } from "./export-release-gates.mjs";
import { EXPORT_SMOKE } from "./lib/build-verify-store.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { recordOverride, verifyForUpload } from "./release-verify-record.mjs";
import { verifyUnityManifest } from "./unity-verify-manifest.mjs";
import { verifyReleaseManifest } from "./verify-manifest.mjs";

const XML = `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.x.y" android:versionCode="4">
  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="36"/>
  <uses-permission android:name="android.permission.INTERNET"/>
  <application android:debuggable="false" android:appCategory="game">
    <activity android:name="com.godot.game.GodotApp" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
    </activity>
  </application>
</manifest>`;

function fixture({ enabled, presetFlag }) {
  const root = makeTempDir("release-gates-billing-");
  const out = join(root, "release.aab");
  writeFileSync(out, "AAB-BYTES");
  const plugins = enabled ? '"res://addons/vendorpay/plugin.cfg"' : "";
  writeFileSync(
    join(root, "project.godot"),
    `[application]\nconfig/name="T"\n\n[editor_plugins]\nenabled=PackedStringArray(${plugins})\n`,
  );
  mkdirSync(join(root, "addons", "vendorpay"), { recursive: true });
  writeFileSync(join(root, "addons", "vendorpay", "plugin.cfg"), '[plugin]\nname="vendorpay"\n');
  writeFileSync(
    join(root, "addons", "vendorpay", "export.gd"),
    'func deps(): return ["com.android.billingclient:billing:7.0.0"]\n',
  );
  if (presetFlag)
    writeFileSync(
      join(root, "export_presets.cfg"),
      '[preset.0]\nname="Android"\nplatform="Android"\n\n[preset.0.options]\nplugins/vendorpay=true\n',
    );
  return { root, out };
}

const run = (root, out, track = "production") =>
  runReleaseGates(out, root, {
    track,
    log: () => {},
    manifestFn: (aab, opts) =>
      verifyReleaseManifest(aab, {
        ...opts,
        dumpManifestFn: async () => ({ ok: true, xml: XML }),
        readAbisFn: () => ["arm64-v8a"],
      }),
    auditFn: (aab, proj, opts) =>
      auditPackage(aab, proj, { ...opts, entries: [], dexFiles: [], forbiddenRoots: [] }),
    placeholderFn: () => ({ ok: true, binding: "artifact", reason: "ok", counts: {}, items: [] }),
    recordOpts: { root },
  });

const lastRecord = (root) => {
  const l = JSON.parse(
    readFileSync(join(root, ".playdreams", "var", "state", "release-verify.json"), "utf8"),
  );
  return l[l.length - 1];
};

test("a NON-godot-iap enabled billing plugin requires BILLING and the billing dex", async () => {
  const { root, out } = fixture({ enabled: true, presetFlag: false });
  try {
    const gate = await run(root, out);
    assert.equal(gate.pass, false);
    assert.match(gate.reason, /Tier-0 manifest gate FAILED/);
    const rec = lastRecord(root);
    assert.equal(rec.manifestGate.ok, false, "BILLING permission absent must fail the manifest");
    assert.ok(
      rec.packageAudit.missing.some((m) => m.startsWith("billing-dex:")),
      `audit must demand billing classes: ${JSON.stringify(rec.packageAudit.missing)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("flag-on (billing plugin disabled, preset flag still on) blocks BOTH gates", async () => {
  const { root, out } = fixture({ enabled: false, presetFlag: true });
  try {
    const gate = await run(root, out);
    assert.equal(gate.pass, false);
    const rec = lastRecord(root);
    assert.equal(rec.manifestGate.ok, false, "billing-plugin-state must fail the manifest gate");
    assert.equal(rec.packageAudit.ok, false, "the audit must not discard flag-on");
    assert.ok(rec.packageAudit.missing.includes("billing-plugin-state:vendorpay"));
    assert.ok(!rec.packageAudit.missing.some((m) => m.startsWith("billing-dex:")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a UNITY project routes to the Unity gates and records engine:unity (B17)", async () => {
  const root = makeTempDir("release-gates-unity-");
  try {
    mkdirSync(join(root, "ProjectSettings"), { recursive: true });
    writeFileSync(join(root, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000\n");
    writeFileSync(
      join(root, "ProjectSettings", "ProjectSettings.asset"),
      "PlayerSettings:\n  applicationIdentifier:\n    Android: com.x.y\n",
    );
    const out = join(root, "release.aab");
    writeFileSync(out, "AAB-BYTES"); // not a zip: the Unity audit must call it unverifiable
    let manifestOpts = null;
    const gate = await runReleaseGates(out, root, {
      log: () => {},
      unityManifestFn: (aab, opts) => {
        manifestOpts = opts;
        return verifyUnityManifest(aab, {
          ...opts,
          dumpManifestFn: async () => ({ ok: true, xml: XML }),
          readAbisFn: () => ["arm64-v8a"],
          readDexFn: () => ({ dexFiles: [], error: null }),
        });
      },
      auditFn: () => assert.fail("the Godot package audit must not run on a Unity project"),
      manifestFn: () => assert.fail("the Godot manifest gate must not run on a Unity project"),
      placeholderFn: () => ({ ok: true, binding: "artifact", reason: "ok", counts: {}, items: [] }),
      recordOpts: { root },
    });
    assert.equal(gate.pass, false);
    assert.equal(manifestOpts.project, root, "the Unity gate reads the project for the package id");
    const rec = lastRecord(root);
    assert.equal(rec.engine, "unity");
    assert.equal(rec.manifestGate.engine, "unity");
    assert.equal(rec.packageAudit.engine, "unity");
    assert.equal(rec.packageAudit.ok, false);
    assert.ok(rec.packageAudit.missing.includes("unverifiable:release.aab"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("export and upload honor a scoped user override with a reason for missing evidence", async () => {
  const { root, out } = fixture({ enabled: false, presetFlag: false });
  writeFileSync(join(root, "export_presets.cfg"), 'package/unique_name="com.x.y"\n');
  assert.equal((await run(root, out, "internal")).pass, true);
  const { artifactHash, versionCode } = lastRecord(root);
  writeFileSync(
    join(root, EXPORT_SMOKE),
    JSON.stringify({
      declared: ["android"],
      verdict: { status: "unverifiable", reason: "android skipped" },
    }),
  );
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs/features"), "file");
  const approve = (reason, track = "internal") =>
    recordOverride(
      {
        artifactHash,
        override: {
          artifactHash,
          versionCode,
          store: "play",
          track,
          approvedBy: "owner",
          requirements: ["exportSmoke", "featureVerify", "launchSmoke"],
          expiresAt: "2999-01-01T00:00:00.000Z",
          reason,
        },
      },
      { root },
    );
  const upload = () =>
    verifyForUpload({ artifactPath: out, store: "play", track: "internal", root });
  for (const [reason, track] of [
    [" ", "internal"],
    ["reviewed", "closed"],
  ]) {
    approve(reason, track);
    assert.equal((await run(root, out, "internal")).pass, false);
    assert.equal(upload().ok, false);
  }
  approve("owner reviewed the unverified targets");
  const gate = await run(root, out, "internal");
  assert.equal(gate.pass, true, gate.reason);
  const released = upload();
  assert.equal(released.ok, true, released.reason);
});

test("control: no billing plugin anywhere ⇒ both billing checks stay quiet", async () => {
  const { root, out } = fixture({ enabled: false, presetFlag: false });
  rmSync(join(root, "addons"), { recursive: true, force: true });
  try {
    await run(root, out);
    const rec = lastRecord(root);
    assert.equal(rec.manifestGate.ok, true);
    assert.ok(!rec.packageAudit.missing.some((m) => m.startsWith("billing")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a release build records the commit it was made from, but only when nothing was uncommitted", async () => {
  const { root, out } = fixture({ enabled: false, presetFlag: false });
  await run(root, out);
  assert.equal(lastRecord(root).commit, undefined, "no git: not known");
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
  const commit = (message) => {
    git("add", "project.godot", "addons", ".gitignore");
    git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", message);
    return git("rev-parse", "HEAD").trim();
  };
  git("init", "-q");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(root, ".gitignore"), ".playdreams/var/\n");
  const first = commit("one");
  const built = async (bytes) => {
    writeFileSync(out, bytes);
    await run(root, out);
    return lastRecord(root).commit;
  };
  assert.equal(await built("clean"), first, "the build itself does not count as a change");
  writeFileSync(join(root, "player.gd"), "extends Node\n");
  assert.equal(await built("dirty"), undefined);
  rmSync(join(root, "player.gd"));
  writeFileSync(join(root, "project.godot"), '[application]\nconfig/name="T2"\n');
  const second = commit("two");
  assert.equal(await built("next"), second);
  assert.equal(await built("clean"), first, "the same bytes keep their first commit");
});
