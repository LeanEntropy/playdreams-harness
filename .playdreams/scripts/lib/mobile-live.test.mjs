import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import { fakeSteps, mobileWorkspace, put } from "./mobile-build-testkit.mjs";
import { runLive } from "./mobile-live.mjs";
import { installApk } from "./phone.mjs";

const MARK = `    <!-- capacitor:local-network -->
    <uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK" />
`;
const at = (mobile, file) => join(mobile, "android", file);
const SETTINGS = "app/src/main/assets/capacitor.config.json";
const APP = "app/src/main/AndroidManifest.xml";
// Ctrl+C for the live run only: the test runner listens too, and would end the whole test.
const mine = () => process.listeners("SIGINT").filter((l) => l.name === "liveStop");
const press = () => {
  assert.equal(mine().length, 1, "the live run listens for Ctrl+C");
  mine()[0]("SIGINT");
};

/** What `cap sync` does to the files a live run changes. */
function capSync({ mobile }) {
  put(at(mobile, SETTINGS), readFileSync(join(mobile, "capacitor.config.json")));
  fakeSteps().sync({ mobile });
}

/** A live run in which the person presses Ctrl+C once the app is on the phone. */
function live({ change = {}, reused = false, stays = false } = {}) {
  const w = mobileWorkspace();
  const manifest = at(w.mobile, APP);
  const before = readFileSync(manifest, "utf8");
  const log = [];
  const warned = [];
  const use = {
    machine() {},
    phone: () => ({ adb: "adb", serial: "9A1B", name: "Pixel 6 (9A1B)" }),
    start: async () => ({ ok: true, reused, port: 5173, url: "http://127.0.0.1:5173/" }),
    stop: async () => log.push("stop"),
    answers: async () => stays,
    sync(o) {
      log.push("sync");
      capSync(o);
    },
    async gradle({ to, vars }) {
      const { server } = JSON.parse(readFileSync(at(w.mobile, SETTINGS), "utf8"));
      const http = /<application [^>]*usesCleartextTraffic="true"/.test(
        readFileSync(vars.PLAYDREAMS_LIVE_MANIFEST, "utf8"),
      );
      log.push(`gradle ${server?.url} ${http ? "http" : "no http"}`);
      put(to, "apk");
    },
    install({ file, appId }) {
      log.push(`install ${appId} ${readFileSync(file, "utf8")}`);
      setTimeout(press, 20);
      return { started: true };
    },
    forward: ({ port }) => {
      log.push(`forward ${port}`);
      return Object.assign(async () => log.push("forward ends"), { ready: Promise.resolve() });
    },
    unforward: (_, port) => log.push(`unforward ${port}`),
    ...change,
  };
  const go = () =>
    runLive({
      root: w.root,
      id: "my-game",
      dir: "release",
      env: {},
      use,
      warn: (m) => warned.push(m),
    });
  const left = () => ({
    server: JSON.parse(readFileSync(at(w.mobile, SETTINGS), "utf8")).server,
    manifest: readFileSync(manifest, "utf8") === before,
    builds: readdirSync(join(w.home, "builds")).filter((n) => n !== ".gitignore"),
    handlers: mine().length,
  });
  return { ...w, use, go, log, left, warned, manifest };
}
const CLEAN = {
  server: undefined,
  manifest: true,
  builds: [],
  handlers: 0,
};

test("the live app is built, installed and forwarded, and nothing of it is left", async () => {
  const l = live();
  await l.go();
  assert.deepEqual(l.left(), CLEAN);
  assert.deepEqual(l.log, [
    "sync",
    "gradle http://localhost:5173 http",
    "forward 5173",
    "install com.studio.mygame apk",
    "sync",
    "forward ends",
    "unforward 5173",
    "stop",
  ]);
});

test("a game that was built before is not packed into the live app", async () => {
  const l = live();
  put(join(l.mobile, "www/old-level.json"));
  put(at(l.mobile, "app/src/main/assets/public/old-level.json"));
  await l.go();
  assert.equal(existsSync(at(l.mobile, "app/src/main/assets/public/old-level.json")), false);
});

test("an app the phone cannot update is refused: nothing is uninstalled", async () => {
  for (const [code, says] of [
    ["INSTALL_FAILED_UPDATE_INCOMPATIBLE", /signed with another key.*deletes its saved games/],
    ["INSTALL_FAILED_VERSION_DOWNGRADE", /newer com\.studio\.mygame.*deletes its saved games/],
  ]) {
    const calls = [];
    const run = (_, args) => {
      calls.push(args.slice(2).join(" "));
      return { status: 1, stdout: "", stderr: `Failure [${code}: signatures do not match]` };
    };
    const l = live({ change: { install: (o) => installApk({ ...o, run }) } });
    await assert.rejects(l.go(), says);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /^install -r /);
    assert.deepEqual(l.left(), CLEAN);
  }
  // Capacitor's own `run` uninstalls by itself in these cases, so no code may use it.
  const lib = join(HARNESS_ROOT, ".playdreams/scripts/lib");
  for (const f of readdirSync(lib).filter((n) => /^(mobile-|phone)/.test(n) && !/test/.test(n)))
    assert.doesNotMatch(readFileSync(join(lib, f), "utf8"), /"(run|uninstall|clear)", "/, f);
});

test("a step that fails is reported, and everything after it is still cleaned up", async () => {
  const fails = (name) => () => {
    throw new Error(`${name} broke`);
  };
  const failed = live({ change: { gradle: fails("Gradle") } });
  await assert.rejects(failed.go(), /Gradle broke/);
  assert.deepEqual(failed.left(), CLEAN);

  const l = live({
    change: {
      forward: () => Object.assign(async () => fails("adb")(), { ready: Promise.resolve() }),
      unforward: fails("unforward"),
    },
  });
  await assert.rejects(l.go(), /not cleaned up completely.*adb broke.*unforward broke/);
  assert.deepEqual(l.left(), CLEAN);
  assert.equal(l.log.at(-1), "stop", "the dev server is still stopped");
  assert.equal(l.warned.length, 2);
});

test("Ctrl+C during any step, and again during the clean-up, still cleans up", async () => {
  for (const name of ["start", "sync", "gradle", "install"]) {
    const l = live();
    const real = l.use[name];
    l.use[name] = (...a) => {
      press();
      return real(...a);
    };
    const stop = l.use.stop;
    l.use.stop = async () => {
      press();
      await new Promise((r) => setTimeout(r, 20));
      return stop();
    };
    await l.go();
    assert.equal(l.log.at(-1), "stop", name);
    if (name !== "install") assert.ok(!l.log.some((x) => /^install/.test(x)), name);
    if (name === "start") {
      assert.deepEqual(l.log, ["sync", "stop"], "only the clean-up runs");
    }
    assert.deepEqual(l.left(), CLEAN, name);
  }
});

test("a dev server that was already running goes on running", async () => {
  const l = live({ reused: true });
  await l.go();
  assert.ok(!l.log.includes("stop"));
});

test("a dev server that goes on after being told to stop is reported, not called stopped", async () => {
  const l = live({ stays: true });
  await l.go();
  assert.match(l.warned.join(), /http:\/\/127\.0\.0\.1:5173\/ is still running.*5173/);
  const unsure = live({ change: { stop: async () => ({ ok: false, error: "part of it" }) } });
  await unsure.go();
  assert.deepEqual(unsure.warned, ["part of it"]);
  const kept = live({ stays: true, reused: true });
  await kept.go();
  assert.deepEqual(kept.warned, [], "one that was running before is meant to go on");
});

test("a server address that could not be taken out is reported, never ignored", async () => {
  let n = 0;
  const l = live({ change: { sync: (o) => n++ === 0 && capSync(o) } });
  await assert.rejects(l.go(), /still points at http:\/\/localhost:5173/);
});

test("the mark of a killed `cap run` is taken out before the live app is built", async () => {
  const l = live();
  const clean = readFileSync(l.manifest, "utf8");
  writeFileSync(l.manifest, clean.replace("</manifest>", `${MARK}</manifest>`));
  await l.go();
  assert.equal(readFileSync(l.manifest, "utf8"), clean);
});
