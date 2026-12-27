// release-args — what `store-deploy.mjs upload` lets through to fastlane. Options that would make it
// send something else than the checks judge and the approval names are refused. The environment is built
// here, and the command runs in an empty folder of its own (lib/release-send.mjs): fastlane looks for a
// Fastfile, Appfile, Supplyfile, Deliverfile and dotenv files only in its working folder and in the
// `fastlane` folder there, never above it or in the home folder.
import nodeFs from "node:fs";
import { join } from "node:path";
import { rolloutOk } from "./release-manifest.mjs";

const no = (status, reason) => ({ status, reason });
// Apple allows 12 and 1.2.3. A leading zero would be approved as another number than the one sent.
const isBuildNumber = (v) => /^([1-9]\d*|\d+(\.\d+){1,2})$/.test(String(v ?? ""));

/** What parseArgs could not take, and a track that fastlane and the checks could read differently. */
export function optionRefusal(a) {
  if (a.bad.length)
    return no("bad_option", `unknown, or without its value: ${a.bad.join(", ")}. Nothing was done`);
  for (const track of [a.track, a.fromTrack ?? "internal"])
    if (track === "" || track !== track.trim() || /[\p{C}":]/u.test(track))
      return no("bad_track", `${JSON.stringify(track)} is not a track name. Nothing was done`);
  return null;
}

const LANE_ONLY = { lane: "--lane", screenshots: "--screenshots", locale: "--locale" };
Object.assign(LANE_ONLY, { groups: "--groups", external: "--external" });
Object.assign(LANE_ONLY, { changelogSha256: "--changelog-sha256", privateHome: "--private-home" });

export function flagRefusal(a) {
  for (const [key, flag] of Object.entries(LANE_ONLY))
    if (a[key] !== undefined)
      return no("bad_option", `${flag} belongs to lane-approval, not to upload`);
  if (a.testflight && (a.submit || a.publishMetadata))
    return no(
      "testflight_conflict",
      "--testflight only sends a build to TestFlight. Run --submit or --publish-metadata as a separate upload, which gets the App Store checks",
    );
  if (a.testflight && !a.artifact)
    return no(
      "testflight_file_required",
      "--testflight needs the build: --artifact <path to .ipa>",
    );
  if (a.store === "apple" && a.submit && !a.artifact && !isBuildNumber(a.versionCode))
    return no(
      "build_number_required",
      "--submit without a file submits a build that is already in App Store Connect. Name it: --version-code <build number>",
    );
  if (a.rollout === null || a.rollout === undefined) return null;
  if (a.store === "apple" || a.releaseNotesOnly)
    return no("bad_rollout", "--rollout is only for sending a build to Google Play");
  if (!rolloutOk(a.rollout))
    return no("bad_rollout", "--rollout must be a number above 0 and at most 1, such as 0.1");
  return null;
}

// Where fastlane finds the system, Ruby, its gems, Apple's Transporter and a proxy. Nothing here says what is sent.
const NEEDED =
  /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|USER|USERNAME|LOGNAME|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES.*|COMMONPROGRAMFILES.*|SHELL|TERM|TZ|LANG|LC_\w+|HTTPS?_PROXY|NO_PROXY|SSL_CERT_(FILE|DIR)|JAVA_HOME|JAVA_TOOL_OPTIONS|DEVELOPER_DIR|GEM_(HOME|PATH)|BUNDLE_(PATH|APP_CONFIG|USER_HOME)|FASTLANE_ITUNES_TRANSPORTER_PATH|(RBENV|ASDF|RVM)_\w+)$/i;
export const APPLE_KEY = "APP_STORE_CONNECT_API_KEY";

/**
 * The whole environment of an `upload`'s fastlane. Every other variable is left out, so none of
 * fastlane's own can add to what the command line states. Apple's key goes in as fastlane takes it, for
 * exactly the account that the approval names; Google's is a file named on the command line.
 */
export function fastlaneEnv({ store, env, gemfile = null, fs = nodeFs }) {
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => NEEDED.test(k)));
  if (gemfile) out.BUNDLE_GEMFILE = gemfile;
  if (store === "apple")
    out[APPLE_KEY] = JSON.stringify({
      key_id: env.APPLE_ASC_KEY_ID,
      issuer_id: env.APPLE_ASC_ISSUER_ID,
      key: fs.readFileSync(env.APPLE_ASC_KEY_P8, "utf8"),
      in_house: false,
    });
  return out;
}

/**
 * Names, never values, of the user's own fastlane settings. `upload` uses none of them; in a lane they
 * can change what is sent. `standard`: the Supplyfile that init wrote, which is not worth a mention.
 */
export function fastlaneSettings({ cwd, env, standard = "", fs = nodeFs }) {
  const vars = Object.keys(env).filter((k) => /^(supply|deliver|pilot)_/i.test(k));
  const plain = (s) => s.replaceAll("\r", "").trim();
  const own = (f) =>
    fs.existsSync(join(cwd, f)) &&
    !(f.endsWith("Supplyfile") && plain(fs.readFileSync(join(cwd, f), "utf8")) === plain(standard));
  const files = ["Supplyfile", "Deliverfile", ".env"].map((f) => `fastlane/${f}`);
  return [...vars.sort(), ...files.filter(own)].join(", ");
}
