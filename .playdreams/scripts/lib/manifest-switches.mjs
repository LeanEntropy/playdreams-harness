// The two switches a store build has to have plainly off: debugging and unencrypted http. PURE; the
// JS lane's own rows (app-rules.mjs, release-app.mjs) judge a value the same way, through `notOff`.
//
// Neither Godot nor Unity writes them in an ordinary release build, and absent has a known meaning:
// debugging is off, and http is off for an app that targets API 28 or newer. Anything written there
// but a plain value (@bool/x, @0x7f...) can mean "on", and can differ from phone to phone.
import { findAll, notOff } from "../manifest-xml.mjs";

const DEBUGGABLE = "android:debuggable";
const HTTP = "android:usesCleartextTraffic";
const HTTP_OFF_SINCE = 28;
const PLAINLY_ON = /^(true|1|0xffffffff)$/i;

const WHERE = {
  godot:
    "AndroidManifest.xml or build.gradle under android/build in the Godot project, or the Android plugin that adds it (addons/)",
  unity:
    "the manifests and Gradle templates under Assets/Plugins/Android in the Unity project, or the Android plugin that adds it",
};
const where = (engine) => WHERE[engine] ?? "the Android project, or the plugin that adds it";
const HOW = {
  godot: { [DEBUGGABLE]: "Export a release build. " },
  unity: { [DEBUGGABLE]: "Turn off Development Build in File > Build Profiles. " },
};
const fix = (engine, attr) =>
  `${HOW[engine]?.[attr] ?? ""}Set ${attr}="false", or take it out, in ${where(engine)}`;

/** Release builds only: is debugging off? */
export function debuggableCheck(app, engine) {
  const [on] = notOff(app.attrs, [DEBUGGABLE]);
  return {
    name: "release-hygiene:not-debuggable",
    ok: !on,
    evidence: on
      ? `debugging is on, or not plainly off: ${on}. ${fix(engine, DEBUGGABLE)}`
      : `${DEBUGGABLE} ${app.attrs[DEBUGGABLE] === undefined ? "absent (off)" : "is off"}`,
  };
}

/**
 * Is unencrypted http off for the whole app? A network security file decides instead of the switch on
 * every Android this runs on, and is not read here. `release: false` refuses only a plain "on".
 */
export function cleartextCheck(manifest, app, { engine, release }) {
  const name = "cleartext-traffic";
  const value = app.attrs[HTTP];
  const hasFile = Boolean(app.attrs["android:networkSecurityConfig"]);
  const file = `networkSecurityConfig ${hasFile ? "present" : "absent"}`;
  const [on] = notOff(app.attrs, [HTTP]);
  if (on && !hasFile && (release || PLAINLY_ON.test(value)))
    return {
      name,
      ok: false,
      evidence: `unencrypted http is allowed, or not plainly forbidden: ${on}, ${file}. ${fix(engine, HTTP)}`,
    };
  const raw = findAll(manifest, "uses-sdk")[0]?.attrs["android:targetSdkVersion"];
  const target = Number(raw || Number.NaN);
  if (release && value === undefined && !hasFile && !(target >= HTTP_OFF_SINCE)) {
    const known = Number.isFinite(target);
    return {
      name,
      ok: false,
      ...(known ? {} : { unverifiable: true }),
      evidence: known
        ? `unencrypted http is allowed by default for an app that targets API ${target}. Target API ${HTTP_OFF_SINCE} or newer`
        : `${HTTP} is absent and the target API is unknown, so its default is too. ${fix(engine, HTTP)}`,
    };
  }
  return { name, ok: true, evidence: `${HTTP} ${value ?? "absent"}, ${file}` };
}
