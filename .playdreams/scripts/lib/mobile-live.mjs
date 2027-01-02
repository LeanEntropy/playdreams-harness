// The live run: the app on the phone loads the game from this computer's dev server, over USB, so a
// saved change shows up at once. The harness builds and installs that app itself. Capacitor's own `run`
// uninstalls an app it cannot update, which deletes the player's saves.
// For the time of the run the server's address is in the Android project. It is taken out first thing
// afterwards, and `debug` takes it out too, in case a run was killed before it could.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { startServer, stopServer } from "../web-dev-server.mjs";
import { lockAndroid } from "./android-lock.mjs";
import { spawnSync } from "./env-child.mjs";
import { gradleAppUntil } from "./gradle-run.mjs";
import { openBuild, removeTree } from "./js-release-builds.mjs";
import { ReleaseConfigError } from "./js-release-config.mjs";
import { checkMachine, emptyWww, loadMobile, STEPS } from "./mobile-build.mjs";
import { dropLocalNetwork, LIVE_VARS, liveLeft, markLive } from "./mobile-live-marks.mjs";
import { findPhone, installApk } from "./phone.mjs";
import { keepForward } from "./phone-forward.mjs";

const refuse = (msg) => {
  throw new ReleaseConfigError(msg);
};
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * From now on Ctrl+C ends the run in order and never cuts it short, however often it is pressed.
 * → { asked(), wait, off() }: was it pressed, a promise of that, and back to normal.
 */
function stopRequest(say) {
  let asked = false;
  let tell;
  const wait = new Promise((done) => {
    tell = done;
  });
  const liveStop = () => {
    if (!asked) say("stopping, and taking the live settings out of the Android project");
    asked = true;
    tell();
  };
  for (const signal of SIGNALS) process.on(signal, liveStop);
  return {
    asked: () => asked,
    wait,
    off: () => {
      for (const signal of SIGNALS) process.off(signal, liveStop);
    },
  };
}

export const LIVE = {
  phone: findPhone,
  machine: checkMachine,
  start: (dir) => startServer(dir, { ownOnly: true }),
  stop: stopServer,
  forward: keepForward,
  sync: STEPS.sync,
  gradle: gradleAppUntil,
  install: installApk,
  answers: (url) =>
    fetch(url, { signal: AbortSignal.timeout(3000) }).then(
      () => true,
      () => false,
    ),
  unforward: ({ adb, serial }, port) =>
    spawnSync(adb, ["-s", serial, "reverse", "--remove", `tcp:${port}`], { timeout: 10_000 }),
};

/** Run live until the person stops it. Leaves no trace in the Android project. */
export async function runLive({
  root,
  id,
  dir,
  serial,
  env,
  scrub,
  say = () => {},
  warn = () => {},
  use = LIVE,
}) {
  const { sourceDir, home, mobile, major, config } = loadMobile(root, id, { dir, warn });
  const { appId } = config.mobile;
  use.machine({ major, env, warn });
  const phone = use.phone({ env, serial });
  const unlock = lockAndroid(home, { what: "live run", say });
  const stop = stopRequest(say);
  let server;
  let stopForward;
  let tmp;
  const problems = [];
  try {
    server = await use.start(sourceDir);
    if (!server.ok) refuse(server.error);
    if (server.noHmr)
      warn("the dev server was started for a test, without hot reload. Reload the app by hand");
    const go = async (step) => {
      // One turn of the event loop, in which a Ctrl+C pressed during the last step arrives.
      await new Promise((r) => setImmediate(r));
      if (!stop.asked()) await step();
    };
    await go(() => {
      emptyWww(mobile); // Capacitor wants a page to copy. A live run does not show it.
      dropLocalNetwork(mobile);
      use.sync({ mobile, env, scrub });
      // The phone's own port leads here over the cable, so "localhost" is right and Wi-Fi is not used.
      markLive(mobile, `http://localhost:${server.port}`);
      ({ tmp } = openBuild(home));
    });
    const file = tmp && join(tmp, `${id}-live.apk`);
    await go(async () => {
      say(`building the live app, from ${server.url}. The first time takes several minutes`);
      const android = join(mobile, "android");
      const made = { task: "assembleDebug", type: ".apk", to: file, log: join(tmp, "gradle.log") };
      try {
        await use.gradle({ android, ...made, env, scrub, vars: LIVE_VARS, stopped: stop.wait });
      } catch (e) {
        if (!stop.asked()) throw e;
      }
    });
    await go(async () => {
      stopForward = use.forward({ phone, port: server.port, appId, say });
      await stopForward.ready;
    });
    await go(async () => {
      const { started } = use.install({ phone, file, appId, kept: false });
      say(
        `live on ${phone.name}${started ? "" : ", but it did not start: open it there"}. Stop with Ctrl+C`,
      );
      await stop.wait;
    });
  } finally {
    // The Android project first, and every step whatever became of the one before it.
    const step = async (what, run) => {
      try {
        await run();
      } catch (e) {
        problems.push(`${what} (${e.message})`);
      }
    };
    await step("the live app's permission is still in AndroidManifest.xml", () =>
      dropLocalNetwork(mobile),
    );
    await step("the Android project's settings were not written afresh", () => {
      // A project that was never built has no www/, and the sync needs one.
      if (!existsSync(join(mobile, "www"))) emptyWww(mobile);
      use.sync({ mobile, env, scrub });
    });
    await step("the live app's work folder is still there", () => tmp && removeTree(tmp));
    await step("the phone's connection was not closed", () => stopForward?.());
    await step("the phone's port is still forwarded", () => {
      if (stopForward) use.unforward(phone, server.port);
    });
    await step("the dev server was not stopped", async () => {
      if (!server?.ok || server.reused) return;
      const ended = await use.stop(sourceDir);
      if (await use.answers(server.url))
        warn(
          `the dev server at ${server.url} is still running and keeps the game's folder in use. End it by hand: it is the process on port ${server.port}`,
        );
      else if (ended?.ok === false) warn(ended.error);
    });
    await step("the lock on the Android project was not let go", unlock);
    stop.off();
    for (const p of problems) warn(p);
  }
  const left = liveLeft(mobile);
  if (left)
    refuse(`the Android project still points at ${left}. Run the debug command, which rebuilds it`);
  if (problems.length) refuse(`the live run was not cleaned up completely: ${problems.join("; ")}`);
  return { phone };
}
