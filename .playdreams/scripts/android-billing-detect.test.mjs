import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  auditBillingDex,
  detectBilling,
  detectBillingInProject,
  enabledEditorPlugins,
  iapEnabledInProject,
  projectBillingFlags,
} from "./android-billing-detect.mjs";
import { auditPackage } from "./audit-package.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { billingRequirement, manifestChecks, verifyReleaseManifest } from "./verify-manifest.mjs";

// A GodotGooglePlayBilling v2 plugin laid out the way the official plugin ships: plugin.cfg, an
// export-plugin script that returns the billing client as an Android dependency, and the AARs under
// addons/<x>/bin/android/. Nothing in it is named godot-iap.
const PLUGIN_CFG = `[plugin]\nname="GodotGooglePlayBilling"\nscript="export_plugin.gd"\n`;
const EXPORT_PLUGIN_GD = `@tool
extends EditorPlugin
class AndroidExportPlugin extends EditorExportPlugin:
\tfunc _get_android_dependencies(platform, debug):
\t\treturn PackedStringArray(["com.android.billingclient:billing:7.1.1"])
`;
const pg = (plugins) =>
  `[application]\nconfig/name="Game"\n\n[editor_plugins]\n\nenabled=PackedStringArray(${plugins
    .map((p) => `"res://addons/${p}/plugin.cfg"`)
    .join(", ")})\n\n[gui]\n`;

function writeTree(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, ...rel.split("/"));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
}

function billingProject({ enabled, presets = "", extraPg = "" }) {
  const root = makeTempDir("billing-detect-");
  writeTree(root, {
    "project.godot": pg(enabled) + extraPg,
    "export_presets.cfg": presets,
    "addons/GodotGooglePlayBilling/plugin.cfg": PLUGIN_CFG,
    "addons/GodotGooglePlayBilling/export_plugin.gd": EXPORT_PLUGIN_GD,
    "addons/GodotGooglePlayBilling/bin/android/GodotGooglePlayBilling-release.aar": "PK",
    "addons/gut/plugin.cfg": `[plugin]\nname="GUT"\n`,
  });
  return root;
}

test("GodotGooglePlayBilling enabled in [editor_plugins] → requireBilling:true (no godot-iap needed)", () => {
  const root = billingProject({ enabled: ["gut", "GodotGooglePlayBilling"] });
  const text = pg(["gut", "GodotGooglePlayBilling"]);
  const res = detectBillingInProject(root);
  assert.equal(res.requireBilling, true);
  assert.equal(res.sources[0].plugin, "GodotGooglePlayBilling");
  assert.ok(res.sources[0].via.some((v) => v.endsWith("export_plugin.gd")));
  assert.ok(res.sources[0].via.some((v) => v.endsWith(".aar")));
  assert.deepEqual(res.flagOn, []);
  assert.equal(iapEnabledInProject(text), false);
});

test("plugin removed from [editor_plugins] but its export flag still on → flag-on reported, billing not required", () => {
  const root = billingProject({
    enabled: ["gut"],
    presets: `[preset.0.options]\nplugins/GodotGooglePlayBilling=true\n`,
  });
  const res = detectBillingInProject(root);
  assert.equal(res.requireBilling, false);
  assert.equal(res.flagOn.length, 1);
  assert.match(res.flagOn[0].detail, /NOT enabled in \[editor_plugins\]/);
});

test("disabled billing plugin with an iap project setting on → flag-on; nothing on → silent", () => {
  const files = [
    { relPath: "addons/Shop/plugin.cfg", text: "[plugin]" },
    { relPath: "addons/Shop/android/billing-7.1.1.aar", text: "" },
  ];
  const on = detectBilling({ projectGodotText: `${pg([])}[game]\niap/enabled=true\n`, files });
  assert.equal(on.requireBilling, false);
  assert.deepEqual(on.flagOn[0].flags, ["project.godot game/iap/enabled=true"]);
  const off = detectBilling({ projectGodotText: pg([]), files });
  assert.deepEqual(off.flagOn, []);
});

test("AAR billing evidence only counts under an android/ segment", () => {
  const files = [
    { relPath: "addons/Shop/plugin.cfg", text: "[plugin]" },
    { relPath: "addons/Shop/docs/billing.aar", text: "" },
  ];
  assert.equal(detectBilling({ projectGodotText: pg(["Shop"]), files }).requireBilling, false);
});

test("v1 .gdap declaring the billing client is required only when its preset flag is on", () => {
  const gdap = {
    relPath: "android/plugins/GodotGooglePlayBilling.gdap",
    text: `[config]\nname="GodotGooglePlayBilling"\nbinary_type="local"\n\n[dependencies]\nremote=["com.android.billingclient:billing:6.0.1"]\n`,
  };
  const on = detectBilling({
    exportPresetsText: "plugins/GodotGooglePlayBilling=true\n",
    files: [gdap],
  });
  assert.equal(on.requireBilling, true);
  assert.equal(on.sources[0].kind, "v1-gdap");
  assert.equal(detectBilling({ files: [gdap] }).requireBilling, false);
});

test("godot-iap stays a special case: enabled ⇒ billing even with no files scanned", () => {
  const text = pg(["gut", "godot-iap"]);
  assert.equal(iapEnabledInProject(text), true);
  assert.equal(detectBilling({ projectGodotText: text }).requireBilling, true);
  assert.equal(detectBilling({ projectGodotText: pg(["gut"]) }).requireBilling, false);
});

test("enabledEditorPlugins / projectBillingFlags parse only their own scope", () => {
  assert.deepEqual(enabledEditorPlugins(pg(["a", "b"])), [
    "addons/a/plugin.cfg",
    "addons/b/plugin.cfg",
  ]);
  assert.deepEqual(enabledEditorPlugins(""), []);
  assert.deepEqual(
    projectBillingFlags("[editor_plugins]\nbilling=true\n[x]\nbilling_on=false\n"),
    [],
  );
});

test("auditBillingDex: prefix present passes; absent or no dex fails closed", () => {
  const withPrefix = Buffer.from("dex\n035\0...Lcom/android/billingclient/api/BillingClient;...");
  assert.equal(auditBillingDex([{ name: "base/dex/classes2.dex", bytes: withPrefix }]).ok, true);
  const without = auditBillingDex([
    { name: "base/dex/classes.dex", bytes: Buffer.from("dex\n035\0Lorg/godotengine/godot/Godot;") },
  ]);
  assert.equal(without.ok, false);
  assert.equal(without.missing[0].type, "billing-dex");
  assert.equal(auditBillingDex([]).ok, false);
});

// ── wiring into the gates (kept here: the gates' own test files are already over the line cap) ──
const MANIFEST = `<manifest package="com.x.y" android:versionCode="3">
  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="36"/>
  <uses-permission android:name="android.permission.INTERNET"/>
  <uses-permission android:name="com.android.vending.BILLING"/>
  <application android:appCategory="game"><activity android:name="A" android:exported="true"><intent-filter>
    <action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/>
  </intent-filter></activity></application></manifest>`;

test("verify-manifest: a flag-on build is a FAILING billing-plugin-state check, never a pass", async () => {
  const flagOn = [
    { plugin: "GodotGooglePlayBilling", flags: ["x"], detail: "disabled but flag on" },
  ];
  const res = manifestChecks(MANIFEST, { billingFlagOn: flagOn });
  assert.equal(res.ok, false);
  const c = res.checks.find((k) => k.name === "billing-plugin-state");
  assert.equal(c.ok, false);
  assert.match(c.evidence, /disabled but flag on/);
  assert.equal(manifestChecks(MANIFEST, {}).ok, true);
  const run = await verifyReleaseManifest("x.aab", {
    billingFlagOn: flagOn,
    log: () => {},
    dumpManifestFn: async () => ({ ok: true, xml: MANIFEST }),
    readAbisFn: () => ["arm64-v8a"],
  });
  assert.equal(run.ok, false);
});

test("verify-manifest: billingRequirement derives requireBilling from a non-godot-iap plugin", () => {
  const r = billingRequirement(billingProject({ enabled: ["GodotGooglePlayBilling"] }));
  assert.equal(r.requireBilling, true);
  assert.deepEqual(r.billingFlagOn, []);
});

const auditOpts = (dexFiles, requireBilling) => ({
  entries: ["base/lib/arm64-v8a/libgodot_android.so", "base/dex/classes.dex"],
  projectGodotText: "",
  gdextensions: [],
  gradleFiles: [],
  javaPlugins: [],
  exportPresetsText: "",
  forbiddenRoots: [],
  requireBilling,
  dexFiles,
});

test("audit-package: billing required + dex without the billingclient prefix → FAIL", () => {
  const dex = [
    { name: "base/dex/classes.dex", bytes: Buffer.from("Lorg/godotengine/godot/Godot;") },
  ];
  const res = auditPackage("x.aab", "proj", auditOpts(dex, true));
  assert.equal(res.ok, false);
  assert.ok(res.missing.some((m) => m.type === "billing-dex"));
});

test("audit-package: billing required + prefix present → PASS; not required → no dex check", () => {
  const dex = [
    {
      name: "base/dex/classes2.dex",
      bytes: Buffer.from("Lcom/android/billingclient/api/BillingClient;"),
    },
  ];
  assert.equal(auditPackage("x.aab", "proj", auditOpts(dex, true)).ok, true);
  assert.equal(auditPackage("x.aab", "proj", auditOpts([], false)).ok, true);
});

test("audit-package: derives billing from the project when not injected (GodotGooglePlayBilling)", () => {
  const root = billingProject({ enabled: ["GodotGooglePlayBilling"] });
  const opts = auditOpts([{ name: "base/dex/classes.dex", bytes: Buffer.from("nothing") }]);
  delete opts.projectGodotText;
  delete opts.exportPresetsText;
  delete opts.requireBilling;
  const res = auditPackage("x.aab", root, opts);
  assert.ok(res.missing.some((m) => m.type === "billing-dex"));
});

// Minimal STORED-only ZIP (an AAR, or the classes.jar nested inside one).
function zip(entries) {
  const locals = [];
  const centrals = [];
  let off = 0;
  for (const [n, data] of Object.entries(entries)) {
    const name = Buffer.from(n);
    const bytes = Buffer.from(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt32LE(bytes.length, 18);
    lh.writeUInt32LE(bytes.length, 22);
    lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt32LE(bytes.length, 20);
    ch.writeUInt32LE(bytes.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(off, 42);
    centrals.push(Buffer.concat([ch, name]));
    locals.push(Buffer.concat([lh, name, bytes]));
    off += locals.at(-1).length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(centrals.length, 8);
  eocd.writeUInt16LE(centrals.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

function aarProject(aarBytes) {
  const root = makeTempDir("billing-aar-");
  writeTree(root, {
    "project.godot": pg(["Shop"]),
    "addons/Shop/plugin.cfg": `[plugin]\nname="Shop"\n`,
  });
  mkdirSync(join(root, "addons", "Shop", "android"), { recursive: true });
  writeFileSync(join(root, "addons", "Shop", "android", "shop-release.aar"), aarBytes);
  return root;
}

test("an UNNAMED AAR is billing evidence when its classes.jar carries billingclient classes", () => {
  const jar = zip({ "com/android/billingclient/api/BillingClient.class": "x" });
  const res = detectBillingInProject(aarProject(zip({ "classes.jar": jar })));
  assert.equal(res.requireBilling, true);
  assert.ok(res.sources[0].via.some((v) => v.endsWith("shop-release.aar")));
  assert.deepEqual(res.unverifiable, []);
});

test("an AAR without billing classes is not evidence; an uninspectable one is unverifiable", () => {
  const plain = zip({ "classes.jar": zip({ "com/shop/Shop.class": "x" }) });
  const none = detectBillingInProject(aarProject(plain));
  assert.equal(none.requireBilling, false);
  assert.deepEqual(none.unverifiable, []);
  const broken = detectBillingInProject(aarProject("not a zip"));
  assert.equal(broken.requireBilling, false);
  assert.equal(broken.unverifiable[0].plugin, "Shop");
  const audit = auditPackage("x.aab", "proj", {
    entries: [],
    requireBilling: false,
    billingFlagOn: [],
    billingUnverifiable: broken.unverifiable,
    forbiddenRoots: [],
  });
  assert.ok(audit.missing.some((m) => m.type === "billing-unverifiable" && m.item === "Shop"));
});
