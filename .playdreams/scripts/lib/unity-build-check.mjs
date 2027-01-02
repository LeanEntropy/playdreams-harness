// What a finished Unity build left behind, and whether it is what was asked for. Unity's own "Success"
// is not enough: it also reports success for an APK named .aab, and for a Windows program named .aab.
// Every check returns { status: "pass"|"fail"|"unverifiable", reason }.
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { listAabEntries } from "../audit-package-io.mjs";
import { spawn } from "./env-child.mjs";
import { launchProblem } from "./unity-batch.mjs";

const BUILD_OK = /^Build Finished, Result: Success\./m;
const COMPLETED = /Exiting batchmode successfully now!/;
const ERROR_LINES =
  /^(?:Error building Player.*|.*BuildFailedException: .*|UnityException: .*|No keystore passwords were found\..*|-build is expected to be used along with.*)$/gm;
const NO_IL2CPP = /scripting backend \(IL2CPP\) is not installed/;
/** Unity writes this once the first scene is loaded, with and without graphics. */
const FIRST_SCENE = /^UnloadTime: /m;
const START_ERROR = /^(?:[\w.]*Exception: .*|Crash!!!.*)$/m;
const LOAD_MS = 180_000; // a busy machine needs far longer than an idle one
const WATCH_MS = 5_000;

const pass = (reason) => ({ status: "pass", reason });
const fail = (reason) => ({ status: "fail", reason });
const unverifiable = (reason) => ({ status: "unverifiable", reason });

/** Folders Unity puts beside a build that must not reach players. */
export const isPrivateOutput = (name) =>
  /(_BackUpThisFolder_ButDontShipItWithYourGame|_DoNotShip)$/i.test(name);

/** The verdict over one launchUnity() result of a -build run. */
export function judgeBuildRun(run, { timeoutMs = null } = {}) {
  const problem = launchProblem(run, { timeoutMs });
  if (problem) return problem;
  const log = run.log.text.replace(/\r\n/g, "\n");
  if (run.exitCode === 0 && BUILD_OK.test(log) && COMPLETED.test(log))
    return pass("Unity built it");
  // Unity also exits 0 after a failed build, so the exit code alone is never the verdict.
  const why = [...new Set(log.match(ERROR_LINES) ?? [])].slice(0, 3);
  if (NO_IL2CPP.test(log))
    why.push('install "Windows Build Support (IL2CPP)": Unity Hub > Installs > Add modules');
  return fail(
    `Unity did not build it: ${why.join(" | ") || `exit ${run.exitCode ?? "none"}, see the log`}`,
  );
}

/** An Android file is judged by what is inside it, never by its extension. */
export function checkAndroidFile(file, bundle) {
  if (!existsSync(file)) return fail(`no ${path.basename(file)} was written`);
  let names;
  try {
    names = listAabEntries(file);
  } catch (e) {
    return fail(`${path.basename(file)} is damaged: ${e.message}`);
  }
  const isBundle =
    names.includes("BundleConfig.pb") && names.includes("base/manifest/AndroidManifest.xml");
  const isApk = names.includes("AndroidManifest.xml");
  if (bundle ? !isBundle : !isApk)
    return fail(
      `${path.basename(file)} is not an ${bundle ? "app bundle" : "APK"}${bundle && isApk ? ", it is an APK" : ""}`,
    );
  const libs = names.filter((n) => /(^|\/)lib\/[^/]+\/libunity\.so$/.test(n));
  if (!libs.length) return fail(`${path.basename(file)} has no libunity.so`);
  return pass(
    `${bundle ? "app bundle" : "APK"} for ${libs.map((n) => n.split("/").at(-2)).join(", ")}`,
  );
}

const isExe = (f) => {
  try {
    return readFileSync(f).subarray(0, 2).toString("latin1") === "MZ";
  } catch {
    return false;
  }
};

/** The .exe alone does not run: its data folder and UnityPlayer.dll belong to it. */
export function checkWindowsFolder(exe) {
  const dir = path.dirname(exe);
  const data = `${path.basename(exe, ".exe")}_Data`;
  const missing = [];
  if (!isExe(exe)) missing.push(path.basename(exe));
  if (!isExe(path.join(dir, "UnityPlayer.dll"))) missing.push("UnityPlayer.dll");
  const d = path.join(dir, data);
  if (!statSync(d, { throwIfNoEntry: false })?.isDirectory() || !readdirSync(d).length)
    missing.push(data);
  // Which data file holds the first scene depends on the compression setting.
  else if (!["globalgamemanagers", "data.unity3d"].some((f) => existsSync(path.join(d, f))))
    missing.push(`${data}/globalgamemanagers`);
  return missing.length
    ? fail(`the Windows folder is incomplete, missing: ${missing.join(", ")}`)
    : pass("the Windows folder is complete");
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Start the program without a window, wait until its first scene is loaded, and watch it a little
 * longer. A program that ends with an error or logs an exception fails. One that never reports its
 * first scene is unverifiable: "still running" alone proves nothing.
 * deps: { spawn, platform } for tests.
 */
export async function startWindows(
  exe,
  { logFile, loadMs = LOAD_MS, watchMs = WATCH_MS, pollMs = 250, deps = {} },
) {
  if ((deps.platform ?? process.platform) !== "win32")
    return unverifiable("start test: not checked here (it needs Windows)");
  rmSync(logFile, { force: true });
  const child = (deps.spawn ?? spawn)(exe, ["-batchmode", "-logFile", logFile], {
    cwd: path.dirname(exe),
    stdio: "ignore",
  });
  let ended = null;
  child.on("error", (e) => {
    ended ??= { error: e.code ?? e.message };
  });
  child.on("exit", (code) => {
    ended ??= { code };
  });
  const log = () => (existsSync(logFile) ? readFileSync(logFile, "utf8") : "");
  const until = async (ms, done) => {
    const end = Date.now() + ms;
    while (!ended && Date.now() < end && !done()) await sleep(pollMs);
  };
  await until(loadMs, () => FIRST_SCENE.test(log()));
  const loaded = FIRST_SCENE.test(log());
  if (loaded) await until(watchMs, () => false);
  if (!ended) child.kill("SIGKILL");
  if (ended?.error) return fail(`the program did not start: ${ended.error}`);
  if (ended && ended.code !== 0) return fail(`the program ended with exit code ${ended.code}`);
  const bad = START_ERROR.exec(log());
  if (bad) return fail(`the program started with an error: ${bad[0].trim()}`);
  if (!FIRST_SCENE.test(log()))
    return unverifiable(
      `start test: its log shows no loaded scene${ended ? "" : ` after ${loadMs / 1000} s`}`,
    );
  return pass("it started and loaded its first scene");
}
