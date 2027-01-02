// The Android phone on the other end of the USB cable, through adb. Everything here says in plain
// words what the person has to do on the phone.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveSdk } from "../android-toolchain.mjs";
import { spawnSync } from "./env-child.mjs";
import { ReleaseConfigError } from "./js-release-config.mjs";
import { timeLimits } from "./time-limits.mjs";

const refuse = (msg) => {
  throw new ReleaseConfigError(msg);
};
const ask = (cmd, args, { timeout = 30_000 } = {}) =>
  spawnSync(cmd, args, { encoding: "utf8", input: "", timeout });

export const CONNECT =
  'On the phone: open Settings > About phone and tap "Build number" seven times, then turn on "USB debugging" in Settings > System > Developer options. Connect it with a data cable and accept the question on its screen';

const STATES = {
  unauthorized: 'is waiting for you: unlock it and accept "Allow USB debugging"',
  offline: "does not answer: unplug it and plug it in again",
};

/** `adb devices -l` → [{ serial, state, name }] */
export function parseDevices(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((l) => /^(\S+)\s+(device|offline|unauthorized|authorizing|no permissions)\b(.*)$/.exec(l))
    .filter(Boolean)
    .map(([, serial, state, rest]) => {
      const model = /\bmodel:(\S+)/.exec(rest)?.[1].replaceAll("_", " ");
      return { serial, state, name: model ? `${model} (${serial})` : serial };
    });
}

/** The one phone to use: { adb, serial, name, emulator }. Refuses with the next step for the person. */
export function findPhone({ env, serial, run = ask }) {
  const sdk = resolveSdk(env);
  const adb = sdk && join(sdk, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb");
  if (!adb || !existsSync(adb))
    refuse('adb is not installed. Install "platform-tools" in Android Studio\'s SDK Manager');
  const out = run(adb, ["devices", "-l"]);
  if (out.status !== 0)
    refuse(`adb does not answer: ${`${out.stderr ?? ""}`.trim() || out.error?.message}`);
  const all = parseDevices(out.stdout).filter((d) => !serial || d.serial === serial);
  const ready = all.filter((d) => d.state === "device");
  if (ready.length > 1)
    refuse(
      `${ready.length} devices are connected. Choose one with --serial: ${ready.map((d) => d.name).join(", ")}`,
    );
  if (ready.length) {
    const [d] = ready;
    return { adb, ...d, emulator: /^emulator-/.test(d.serial) };
  }
  if (all.length)
    refuse(
      all.map((d) => `${d.name} ${STATES[d.state] ?? `is not ready (${d.state})`}`).join(". "),
    );
  return refuse(serial ? `no device ${serial} is connected` : `no phone is connected. ${CONNECT}`);
}

const PROBLEMS = {
  INSTALL_FAILED_UPDATE_INCOMPATIBLE: ({ appId }) =>
    `the phone has ${appId} signed with another key, so it cannot be updated. Uninstall it on the phone first. That deletes its saved games`,
  INSTALL_FAILED_VERSION_DOWNGRADE: ({ appId }) =>
    `the phone has a newer ${appId}, probably a release. Uninstall it on the phone first. That deletes its saved games`,
  INSTALL_FAILED_OLDER_SDK: () => "the phone's Android version is too old for this app",
  INSTALL_FAILED_INSUFFICIENT_STORAGE: () => "the phone is full",
  INSTALL_FAILED_USER_RESTRICTED: () =>
    'the phone refused. Accept the question on its screen; some brands also need "Install via USB" in Developer options',
};

/** The phone's own command that starts an app without knowing its activity. */
export const START = (appId) => [
  "monkey",
  "-p",
  appId,
  "-c",
  "android.intent.category.LAUNCHER",
  "1",
];

/**
 * Install the APK over an earlier one, keeping its saves, and start it. → { started }
 * The phone itself compares the two before it changes anything. When they do not fit, this refuses:
 * the harness never uninstalls an app or clears its data. `kept`: the file stays where it is.
 */
export function installApk({ phone, file, appId, kept = true, run = ask }) {
  const adb = (args, opts) => run(phone.adb, ["-s", phone.serial, ...args], opts);
  const out = adb(["install", "-r", file], { timeout: timeLimits().totalMs });
  const said = `${out.stdout ?? ""}\n${out.stderr ?? ""}`;
  if (out.status !== 0 || !/^Success/m.test(said)) {
    const code = /INSTALL_[A-Z_]+/.exec(said)?.[0];
    const why = PROBLEMS[code]?.({ appId }) ?? (said.trim() || out.error?.message);
    refuse(`the app was built but not installed: ${why}${kept ? `. It is at ${file}` : ""}`);
  }
  return { started: adb(["shell", ...START(appId)]).status === 0 };
}
