// Mobile release: turns a JS game into an Android app with Capacitor, and puts it on a phone.
//
//   node .playdreams/scripts/capacitor-doctor.mjs     # first: is this computer ready?
//   node .playdreams/scripts/mobile-release.mjs init --id <id> --app-id com.studio.mygame
//        [--name "My Game"] [--orientation landscape|portrait|any] [--capacitor 8]
//        [--last-version-code <n>] [--source <folder>]
//   node .playdreams/scripts/mobile-release.mjs debug --id <id> [--install] [--serial <device>]
//   node .playdreams/scripts/mobile-release.mjs run   --id <id> --live [--serial <device>]
//   node .playdreams/scripts/mobile-release.mjs release --id <id> [--last-version-code <n>]
//   node .playdreams/scripts/mobile-release.mjs upgrade --id <id> --to 9
//
// `init` creates release/<id>/mobile/, an npm project of its own, and downloads Capacitor there. The
// game and its folder are not touched. Running it again changes nothing. If only mobile/ was lost, it is
// made again from the settings saved in release.json.
// --app-id can never change once the app is published. --last-version-code is for an app that is
// already in the store: the highest version code it has used. --dir <folder> keeps releases
// somewhere other than release/. --root <dir> is the project.
//
// `debug` builds the game afresh, makes an APK, checks the finished file and keeps it in a new folder
// under release/<id>/builds/. --install also puts it on the phone connected by USB, over the earlier
// one, and starts it. A debug APK is for testing: it cannot be published.
// What a build's checks find is a warning, and the app is kept. A store upload refuses a release with such
// findings. Only a password or key inside the app stops a build, until the user allows it.
//
// `run --live` puts an app on the phone that loads the game from this computer's dev server, so a saved
// change shows at once. It ends with Ctrl+C. That app has no native shell (pause, sound and Back are
// only right in a `debug` build) and works only while the command runs.
//
// `release` makes the signed AAB that Google Play takes, with your upload key, and checks the finished
// file. It is kept in release/<id>/builds/android-<version code>/. Nothing is uploaded anywhere. The key
// is named in the project's .env (GODOT_ANDROID_KEYSTORE_RELEASE_PATH, _USER and _PASSWORD). The first
// release says which version code it has and what that commits you to. --last-version-code can also be
// given here.
//
// `upgrade` moves a Capacitor 8 project to 9 with Capacitor's own migration and ends with a checked
// debug build. Everything must be committed first. It commits nothing itself, and says how to go back.
//
// Exit codes: 0 done (with or without warnings), 1 failed or refused.
import "./lib/script-run.mjs";
import { resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { MAJORS } from "./lib/capacitor-majors.mjs";
import { resolveEnv } from "./lib/env-layers.mjs";
import { runReleaseCli } from "./lib/js-release-cli.mjs";
import { RELEASE_DIR, ReleaseConfigError } from "./lib/js-release-config.mjs";
import { buildDebug } from "./lib/mobile-build.mjs";
import { initMobile } from "./lib/mobile-init.mjs";
import { findPhone, installApk } from "./lib/phone.mjs";
import { report, verdict } from "./verdict.mjs";

const TOOL = "mobile-release";
const say = (msg) => console.log(`[${TOOL}] ${msg}`);

const warn = (msg) => console.warn(`[${TOOL}] warning: ${msg}`);

const done = (detail) =>
  report(TOOL, verdict({ status: "pass", checked: 1, of: 1, unit: "Android project(s)", detail }));

function init(flags) {
  const r = initMobile({
    ...flags,
    appId: flags["app-id"],
    lastVersionCode: flags["last-version-code"],
    ...(flags.capacitor === undefined ? {} : { major: Number(flags.capacitor) }),
  });
  if (r.recorded) say(`release.json now says that this app uses Capacitor ${r.recorded}`);
  if (!r.created) return done(`${r.dir} already exists and was left as it is`);
  say(`app ID ${r.config.mobile.appId}: it can never change once the app is published`);
  say(`commit release.json and mobile/. The downloaded packages and www/ are ignored`);
  say(`check this computer with: node .playdreams/scripts/capacitor-doctor.mjs --id ${flags.id}`);
  return done(`created ${r.dir} with Capacitor ${MAJORS[r.major].version}`);
}

function debug({ root, id, dir, install, serial }, refuse) {
  if (serial && !install) return refuse("--serial goes with --install");
  const { env } = resolveEnv({ root, warn: () => {} });
  // Asked first: nobody should wait for a build to learn that the cable is loose. The app is built anyway.
  let phone;
  let missing;
  try {
    phone = install && findPhone({ env, serial });
  } catch (e) {
    if (!(e instanceof ReleaseConfigError)) throw e;
    missing = e.message;
    warn(`the app will be built, but not installed: ${missing}`);
  }
  const built = buildDebug({ root, id, dir, env, say, warn });
  if (built.folder && phone) {
    const { started } = installApk({ phone, file: built.file, appId: built.appId });
    say(`installed on ${phone.name}${started ? " and started" : ". Open it there"}`);
    if (phone.emulator) warn("that is an emulator. Sound, touch and speed need a real phone");
    say("this shows that it installs. Whether it plays well is for you to see on the device");
  }
  const code = report(TOOL, built.verdict);
  if (!missing) return code;
  return report(TOOL, verdict({ status: "fail", reason: `built, but not installed: ${missing}` }));
}

async function runOnPhone({ root, id, dir, live, serial }, refuse) {
  if (!live) return refuse("run needs --live. To install a normal build use: debug --install");
  const { runLive } = await import("./lib/mobile-live.mjs");
  const { env, scrub } = resolveEnv({ root, warn: () => {} });
  const { phone } = await runLive({ root, id, dir, serial, env, scrub, say, warn });
  say(
    `the app on ${phone.name} no longer works on its own. Put the real one back with: debug --install`,
  );
  return report(
    TOOL,
    verdict({
      status: "pass",
      checked: 1,
      of: 1,
      unit: "live run(s)",
      detail: "nothing of it is left in the Android project",
    }),
  );
}

async function release({ root, id, dir, "last-version-code": lastVersionCode }) {
  const { buildRelease } = await import("./lib/mobile-release-build.mjs");
  const { env } = resolveEnv({ root, warn: () => {} });
  const built = await buildRelease({ root, id, dir, env, lastVersionCode, say, warn });
  if (built.folder) {
    if (built.findings.length)
      say(
        "a store upload refuses this build until the warnings above are fixed and it is built again",
      );
    say("nothing was uploaded. Test this very file on a phone first:");
    say(`node .playdreams/scripts/local-launch-smoke.mjs --artifact "${built.file}"`);
    say("then make the folder for your upload in the Play Console:");
    const home = resolve(built.folder, "../..");
    say(
      `node .playdreams/scripts/store-deploy.mjs bundle --store play --release new --project "${root}" --metadata-root "${home}" --artifact "${built.file}"`,
    );
  }
  return report(TOOL, built.verdict);
}

async function upgrade({ root, id, dir, to }) {
  const { upgradeMobile } = await import("./lib/mobile-upgrade.mjs");
  const { env, scrub } = resolveEnv({ root, warn: () => {} });
  const r = upgradeMobile({ root, id, dir, to, env, scrub, say, warn });
  return r.already ? done(`"${id}" already uses Capacitor 9`) : report(TOOL, r.verdict);
}

const COMMANDS = { init, debug, run: runOnPhone, release, upgrade };

export const run = (argv) =>
  runReleaseCli({
    tool: TOOL,
    argv,
    spec: {
      values: [
        "id",
        "app-id",
        "name",
        "orientation",
        "capacitor",
        "last-version-code",
        "source",
        "dir",
        "root",
        "serial",
        "to",
      ],
      booleans: ["install", "live"],
    },
    main: ({ flags, positional, refuse }) => {
      const [name, ...rest] = positional;
      if (!Object.hasOwn(COMMANDS, name ?? "") || rest.length)
        return refuse(`unknown command "${positional.join(" ")}"`);
      if (!flags.id) return refuse("--id is missing");
      return COMMANDS[name]({ dir: RELEASE_DIR, ...flags }, refuse);
    },
  });

if (isEntrypoint(import.meta.url)) process.exitCode = await run(process.argv.slice(2));
