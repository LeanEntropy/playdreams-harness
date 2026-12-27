// release-apple-tool — sending an iPhone app without a Mac. fastlane then hands the app to Apple's own
// tool, Transporter, which needs AppStoreInfo.plist beside the app. On Windows, fastlane writes the
// Apple key into `.appstoreconnect/private_keys` of the home folder and afterwards deletes that whole
// folder, so an upload gets a private home folder, inside the copy that is deleted when it ends.
// Transporter is a Java program and asks Windows for the home folder; only -Duser.home changes that.
// Nothing here refuses an upload: what is missing or at risk is said before the approval.
import nodeFs from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, win32 } from "node:path";
import { sha256File } from "../release-verify-core.mjs";
import { execFileSync } from "./env-child.mjs";
import { projectTmpRoot } from "./project-tmp.mjs";
import { systemTool } from "./windows-tools.mjs";

export const STORE_INFO = "AppStoreInfo.plist";
// Read in fastlane's source: which version hands AppStoreInfo.plist on, and the newest one checked.
const SENDS_INFO = "2.230.0";
const CHECKED = "2.237.0";
const VERSION = /\d+\.\d+\.\d+/;

const isFile = (fs, f) => fs.statSync(f, { throwIfNoEntry: false })?.isFile() ?? false;
const older = (a, b) => a.localeCompare(b, "en", { numeric: true }) < 0;
const envValue = (env, name) =>
  Object.entries(env).find(([k, v]) => k.toUpperCase() === name && v)?.[1];

const PLAIN = /^[\x20-\x7e]+$/;
/**
 * A path to the same folder that Java can read from its options: on Windows it loses letters that are
 * not in the system's code page. Then this is the folder's short name, or null on a drive without them.
 */
export function plainPath(dir, o = {}) {
  const { platform = process.platform, exec = execFileSync, tool = systemTool } = o;
  const { real = nodeFs.realpathSync.native } = o;
  if (platform !== "win32" || PLAIN.test(dir)) return dir;
  try {
    // The folder is given as the working folder, so its name is never read as a command.
    const args = ["/d", "/v:off", "/u", "/c", "for %I in (.) do @echo %~fsI"]; // /u: UTF-16 answer
    const { options } = tool("powershell"); // its working folder is the System32 of this Windows
    const cmd = win32.join(options.cwd, "cmd.exe");
    const short = exec(cmd, args, { ...options, cwd: dir })
      .toString("utf16le")
      .trim();
    // cmd.exe starts in the Windows folder when it can't use this one, such as a network path.
    return PLAIN.test(short) && real(short) === real(dir) ? short : null;
  } catch {
    return null;
  }
}

/** The hash of the AppStoreInfo.plist beside an app, or null. A Mac sends the app without it. */
export function storeInfoHash(ipa, o = {}) {
  const { platform = process.platform, fs = nodeFs, hashFn = sha256File } = o;
  if (!/\.ipa$/i.test(ipa ?? "") || platform === "darwin") return null;
  const file = join(dirname(resolve(ipa)), STORE_INFO);
  return isFile(fs, file) ? hashFn(file) : null;
}

/** The fastlane that will run: Gemfile.lock's when there is a Gemfile, else what fastlane said. */
export function fastlaneVersion(root, said = "", fs = nodeFs) {
  if (!isFile(fs, join(root, "Gemfile"))) return VERSION.exec(said ?? "")?.[0] ?? null;
  const lock = join(root, "Gemfile.lock");
  const text = isFile(fs, lock) ? fs.readFileSync(lock, "utf8") : "";
  return /^ {4}fastlane \((\d+\.\d+\.\d+)\)/m.exec(text)?.[1] ?? null;
}

/**
 * fastlane's environment with `home` as its home folder. `gemPath`: where Ruby found its gems before,
 * because some lie in the real home folder.
 */
export function withPrivateHome(env, home, gemPath = "") {
  const real = envValue(env, "HOME") ?? envValue(env, "USERPROFILE");
  const bundle = envValue(env, "BUNDLE_USER_HOME") ?? (real ? join(real, ".bundle") : undefined);
  const dir = home.replaceAll("\\", "/");
  const own = { HOME: dir, USERPROFILE: dir };
  // After the person's own options: of two that say the same, Java takes the last.
  own.JAVA_TOOL_OPTIONS = `${envValue(env, "JAVA_TOOL_OPTIONS") ?? ""} "-Duser.home=${dir}"`.trim();
  if (bundle) own.BUNDLE_USER_HOME = bundle;
  if (isAbsolute(gemPath)) own.GEM_PATH = gemPath;
  const rest = Object.entries(env).filter(([k]) => !(k.toUpperCase() in own));
  return { ...Object.fromEntries(rest), ...own };
}

function missing({ ipa, env, version, platform, fs, root, plain }) {
  const out = [];
  if (platform === "win32" && root && !plain(projectTmpRoot(root)))
    out.push(
      "the path of the project has letters that Apple's tool can't read, so it won't find the key. Move the project to a folder with only the letters a to z in its path",
    );
  if (!isFile(fs, join(dirname(resolve(ipa)), STORE_INFO)))
    out.push(
      `${STORE_INFO} is not beside ${basename(ipa)}. The Mac build makes it: "fastlane gym --generate_appstore_info", or generateAppStoreInformation = true in the export options. Copy it next to the app`,
    );
  const set = envValue(env, "FASTLANE_ITUNES_TRANSPORTER_PATH");
  const dir = set ?? (platform === "win32" ? "C:/Program Files (x86)/itms" : null);
  const windows = ["iTMSTransporter.cmd", "iTMSTransporter.exe"];
  const names = platform === "win32" ? windows : ["bin/iTMSTransporter"];
  if (!dir || !names.some((n) => isFile(fs, join(dir, n))))
    out.push(
      `Apple's Transporter was not found${dir ? ` in ${dir}` : ""}. Install it from Apple (help.apple.com/itc/transporteruserguide), or set FASTLANE_ITUNES_TRANSPORTER_PATH to its folder`,
    );
  if (!version) out.push(`the fastlane version is unknown; it must be ${SENDS_INFO} or newer`);
  else if (older(version, SENDS_INFO))
    out.push(
      `fastlane ${version} does not give ${STORE_INFO} to Apple's tool, ${SENDS_INFO} and newer do. Change the version in the Gemfile and run "bundle install"`,
    );
  return out;
}

/** Key folders that fastlane may delete, because it does not run with a private home folder. */
function atRisk({ env, version, privateHome, platform, fs }) {
  const newer = Boolean(version) && older(CHECKED, version);
  const usesHome =
    platform === "win32" || envValue(env, "FASTLANE_ITUNES_TRANSPORTER_USE_SHELL_SCRIPT");
  if (!newer && (privateHome || !usesHome)) return null;
  const homes = [envValue(env, "HOME"), envValue(env, "USERPROFILE")].filter(Boolean);
  const dirs = homes.map((h) => join(resolve(h), ".appstoreconnect", "private_keys"));
  const found = [...new Set(dirs)].filter((d) => fs.existsSync(d));
  if (!found.length) return null;
  const why = newer
    ? `PlayDreams checked fastlane up to ${CHECKED}, not ${version}`
    : "this Fastfile gives fastlane no private home folder";
  return `WARNING: fastlane may delete ${found.join(" and ")} with every key in it (${why}). Back that folder up first. A Mac or GitHub avoids this`;
}

/**
 * What to know before an approval is spent on an iPhone app without a Mac; "" when there is nothing.
 * `privateHome`: fastlane gets a home folder of its own, below `root`, the release root.
 */
export function appleSendNotice(o) {
  const { ipa, env, version = null, privateHome = false, platform = process.platform } = o;
  if (!/\.ipa$/i.test(ipa ?? "") || platform === "darwin") return "";
  const { fs = nodeFs, plain = plainPath } = o;
  const root = privateHome ? o.root : null;
  const all = { ipa, env, version, privateHome, platform, fs, root, plain };
  const lacks = missing(all);
  return [
    "Sending an iPhone app without a Mac: PlayDreams never tested this with a real upload. A Mac or GitHub (ios-ci-init.mjs) is recommended",
    // Seen in 2.237.0: it reads the tool's output only after the tool has ended, and the pipe is full by then.
    platform === "win32"
      ? "On Windows, fastlane hangs if Apple's tool prints more than 64 KB. If nothing moves, press Ctrl+C and look in App Store Connect before you try again"
      : null,
    lacks.length ? `This upload is likely to fail: ${lacks.join("; ")}` : null,
    atRisk(all),
  ]
    .filter(Boolean)
    .join(". ");
}
