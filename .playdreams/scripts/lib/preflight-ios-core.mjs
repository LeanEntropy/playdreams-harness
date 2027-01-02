// The checks of the iOS SOURCE preflight (`preflight-ios.mjs`) — everything a release needs that is
// decidable from committed project source on ANY OS, before a macOS runner spends 20 minutes on it:
// the preset, icons, privacy/ATT declarations and the eyewitness record, AdMob ids, the CI secret
// NAMES, and the project's own `release.ios` declaration. Only the archive step is mac-bound.
//
// check = { severity: "blocker"|"warning"|"ok", id, message, fix }. Secret VALUES are never read
// into a message: the secrets check reports names only.
//
// The optional stacks (Firebase, GameAnalytics, native plugins) live in preflight-ios-stacks.mjs and
// are loaded ONLY when the project declares one — an undeclared stack costs nothing and checks nothing.
import nodeFs from "node:fs";
import { join } from "node:path";
import { presetBlockers, resolveIosPreset, sectionKeys } from "../export-ios-preset.mjs";
import { SECRETS } from "../ios-ci-init.mjs";
import { readAttAttestation } from "./att-evidence.mjs";
import { admobIdProblem, admobPublisherOf } from "./ios-admob-ids.mjs";
import { DEFAULT_ADMOB_APP_ID_KEY } from "./release-config.mjs";

export const BLOCKER = "blocker";
export const WARNING = "warning";
export const OK = "ok";

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

// A `res://` (or plain game-dir-relative) path, resolved under the game dir.
export const underGame = (gameDir, p) => join(gameDir, String(p).replace(/^res:\/\//, ""));

// One `key="value"` line of project.godot (null when absent).
export function godotSetting(text, key) {
  const m = new RegExp(`^${esc(key)}\\s*=\\s*"([^"]*)"\\s*$`, "m").exec(String(text ?? ""));
  return m ? m[1] : null;
}

// The resolved iOS preset: { ok, reason } or { ok, name, options, body }.
export function iosPreset(presetText, presetName = null) {
  const text = String(presetText ?? "");
  const r = resolveIosPreset(text, presetName);
  if (!r.ok) return { ok: false, reason: r.reason };
  if (!r.preset.options)
    return {
      ok: false,
      reason: `preset "${r.preset.name}" has no [${r.preset.section.name}.options] section`,
    };
  const o = r.preset.options;
  return {
    ok: true,
    name: r.preset.name,
    options: sectionKeys(text, o),
    body: text.slice(o.bodyStart, o.end),
  };
}

export const tracksUsers = (options) => String(options?.["privacy/tracking_enabled"]) === "true";

const constString = (src, name) =>
  new RegExp(`^const ${esc(name)}(?:\\s*:\\s*\\w+)?\\s*=\\s*"([^"]*)"`, "m").exec(src)?.[1] ?? null;
const constBool = (src, name) => {
  const m = new RegExp(`^const ${esc(name)}(?:\\s*:\\s*bool)?\\s*=\\s*(true|false)`, "m").exec(src);
  return m ? m[1] === "true" : null;
};

function readText(fsLike, file) {
  try {
    return fsLike.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function presetChecks(add, p, { gameDir, env, fsLike }) {
  const o = p.options;
  const pb = presetBlockers({ options: o, teamId: env.APPLE_TEAM_ID ?? null, presetName: p.name });
  let n = 0;
  for (const b of pb.blockers) add(BLOCKER, `preset-${++n}`, b);
  for (const w of pb.warnings) add(WARNING, `preset-${++n}`, w);

  const method = String(o["application/export_method_release"] ?? "");
  if (method === "0") add(OK, "export-method", "release export method: App Store");
  else
    add(
      BLOCKER,
      "export-method",
      `application/export_method_release=${method || "(unset)"} — App Store / TestFlight distribution needs 0`,
      "set the release export method to App Store in the committed iOS preset",
    );

  const minMajor = Number.parseInt(String(o["application/min_ios_version"] ?? ""), 10);
  if (Number.isFinite(minMajor) && minMajor < 15)
    add(
      WARNING,
      "min-ios",
      `application/min_ios_version=${o["application/min_ios_version"]} — below iOS 15, the floor current Godot and ad SDKs build for`,
    );

  if (String(o["application/app_store_team_id"] ?? "").trim())
    add(
      WARNING,
      "team-in-git",
      "application/app_store_team_id is committed — keep it empty; export-ios.mjs patches it from APPLE_TEAM_ID for the export",
    );

  const family = String(o["application/targeted_device_family"] ?? "");
  add(
    OK,
    "device-family",
    `targeted_device_family=${family || "(unset)"}${family === "0" ? " (iPhone only)" : " (includes iPad — the App Store then requires iPad screenshots)"}`,
  );

  const missing = [];
  let slots = 0;
  for (const line of p.body.split(/\r?\n/)) {
    const m = /^(icons\/[A-Za-z0-9_@]+)="(res:\/\/[^"]+)"$/.exec(line.trim());
    if (!m) continue;
    slots++;
    if (!fsLike.existsSync(underGame(gameDir, m[2]))) missing.push(`${m[1]} (${m[2]})`);
  }
  if (missing.length)
    add(
      BLOCKER,
      "icons",
      `icon files missing under the game dir: ${missing.join(", ")}`,
      "add the files or point the preset at existing ones",
    );
  else add(OK, "icons", `${slots} icon slot(s) resolve`);
}

function privacyChecks(add, p, { root, version, distribution, admobAppId, fsLike }) {
  const o = p.options;
  if (!tracksUsers(o)) {
    add(OK, "att-not-declared", "privacy/tracking_enabled is not true — no ATT prompt is owed");
    return;
  }
  if (
    String(o["application/additional_plist_content"] ?? "").includes(
      "NSUserTrackingUsageDescription",
    )
  )
    add(OK, "att-string", "NSUserTrackingUsageDescription present");
  else
    add(
      BLOCKER,
      "att-string",
      "tracking is declared but no NSUserTrackingUsageDescription is in application/additional_plist_content — the ATT prompt cannot be shown",
      "inject <key>NSUserTrackingUsageDescription</key><string>…</string> via application/additional_plist_content",
    );
  const collected = Object.entries(o).filter(
    ([k, v]) => /^privacy\/collected_data\/[^/]+\/collected$/.test(k) && String(v) === "true",
  ).length;
  if (collected) add(OK, "privacy-data", `${collected} collected-data type(s) declared`);
  else
    add(
      BLOCKER,
      "privacy-data",
      "tracking is declared but no privacy/collected_data/<type>/collected=true — the privacy manifest contradicts itself",
      "declare what the app collects in the preset's privacy section",
    );

  const att = readAttAttestation(root, version, { admobAppId, readFileFn: fsLike.readFileSync });
  if (att.attested) {
    add(OK, "att-prompt", `ATT prompt attested for ${version}: ${att.reason}`);
    return;
  }
  const fix = `a PERSON installs this build fresh on a device in a non-EEA locale, watches the prompt, then: node .playdreams/scripts/att-attest.mjs --version ${version || "<x.y.z>"} --device "<model / iOS>" --locale en-US --observed prompt-shown --witness "<name>" --i-saw-it`;
  if (distribution === "internal")
    add(
      WARNING,
      "att-prompt",
      `internal TestFlight only, so this does not block: ${att.reason}. External TestFlight and App Store submission still block until it is recorded`,
      fix,
    );
  else
    add(
      BLOCKER,
      "att-prompt",
      `no eyewitness record that the ATT prompt appears: ${att.reason}`,
      fix,
    );
}

function admobChecks(add, { config, projectGodotText, gameDir, fsLike }) {
  const admob = config.ios.admob;
  const key = admob?.appIdKey ?? DEFAULT_ADMOB_APP_ID_KEY;
  const appId = godotSetting(projectGodotText, key);
  if (!admob && appId === null) return;
  const appProblem = admobIdProblem(appId ?? "", "app");
  if (appProblem)
    add(
      BLOCKER,
      "admob-app-id",
      `the AdMob iOS app id (${key} in project.godot) ${appProblem}`,
      `set ${key} to the real iOS app id from the AdMob console`,
    );
  else add(OK, "admob-app-id", `AdMob iOS app id set: ${appId}`);
  if (!admob) return;

  const appPub = admobPublisherOf(appId ?? "");
  const problems = [];
  for (const u of admob.units) {
    const src = readText(fsLike, underGame(gameDir, u.file));
    const value = src === null ? null : constString(src, u.const);
    if (value === null) {
      problems.push(`${u.const} could not be read from ${u.file}`);
      continue;
    }
    const pr = admobIdProblem(value, "unit");
    if (pr) problems.push(`${u.const} ${pr}`);
    const unitPub = admobPublisherOf(value);
    if (!pr && appPub && unitPub && unitPub !== appPub)
      problems.push(`${u.const} is under publisher ${unitPub} but the app id is under ${appPub}`);
  }
  if (admob.testFlag) {
    const src = readText(fsLike, underGame(gameDir, admob.testFlag.file));
    const flag = src === null ? null : constBool(src, admob.testFlag.const);
    if (flag === null)
      problems.push(
        `${admob.testFlag.const} could not be read as a bool from ${admob.testFlag.file}`,
      );
    else if (flag)
      problems.push(`${admob.testFlag.const} is true, which routes ads to Google's test units`);
  }
  for (const pr of problems)
    add(
      BLOCKER,
      "admob-units",
      `AdMob iOS ad units not production-configured: ${pr}`,
      "set the real iOS unit ids from the AdMob console and keep the test flag false",
    );
  if (!problems.length)
    add(OK, "admob-units", `${admob.units.length} AdMob unit(s) production-configured`);
}

export function coreChecks({
  root,
  gameDir,
  presetText,
  projectGodotText = "",
  config,
  env = {},
  version = "",
  distribution = "external",
  fsLike = nodeFs,
  presetName = null,
}) {
  const checks = [];
  const add = (severity, id, message, fix = "") => checks.push({ severity, id, message, fix });

  for (const e of config.errors)
    add(
      BLOCKER,
      "release-config",
      `.playdreams/config.json release declaration: ${e}`,
      "fix the release.ios block (see _ios-export.md § Verification posture)",
    );

  const p = iosPreset(presetText, presetName);
  if (!p.ok) add(BLOCKER, "preset", p.reason, "commit an iOS export preset in export_presets.cfg");
  else {
    presetChecks(add, p, { gameDir, env, fsLike });
    const key = config.ios.admob?.appIdKey ?? DEFAULT_ADMOB_APP_ID_KEY;
    const admobAppId = godotSetting(projectGodotText, key) ?? "";
    privacyChecks(add, p, { root, version, distribution, admobAppId, fsLike });
  }
  admobChecks(add, { config, projectGodotText, gameDir, fsLike });

  const unset = SECRETS.map((s) => s.name).filter((n) => !String(env[n] ?? "").trim());
  if (unset.length)
    add(
      WARNING,
      "secrets",
      `not set in THIS environment: ${unset.join(", ")} — required where the CI job runs, not necessarily here`,
    );
  else add(OK, "secrets", `all ${SECRETS.length} CI secret names are set in this environment`);
  return checks;
}

export async function stackChecks({
  root,
  gameDir,
  presetText,
  config,
  fsLike = nodeFs,
  presetName = null,
  isTracked,
}) {
  if (!config.ios.stacks.length) return [];
  const { stackChecksFor } = await import("./preflight-ios-stacks.mjs");
  const p = iosPreset(presetText, presetName);
  return stackChecksFor({
    root,
    gameDir,
    options: p.ok ? p.options : {},
    config,
    fsLike,
    isTracked,
  });
}
