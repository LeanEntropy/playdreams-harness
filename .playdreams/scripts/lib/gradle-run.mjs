// Runs the Gradle wrapper of a Capacitor project and finds the one app it made.
import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { resolveJdk, resolveSdk } from "../android-toolchain.mjs";
import { buildFile, endBuild, forgetBuild, initScript } from "./build-process.mjs";
import { spawnCmd, spawnSyncCmd } from "./env-child.mjs";
import { removeTree } from "./js-release-builds.mjs";
import { ReleaseConfigError } from "./js-release-config.mjs";
import { readIdentity } from "./proc-identity.mjs";
import { closeLease } from "./proc-lease.mjs";

const END_MS = 15_000;
const refuse = (msg) => {
  throw new ReleaseConfigError(msg);
};

/** The environment of every Android tool: the JDK and SDK the doctor checked, not those on PATH. */
export function androidEnv(env) {
  const [jdk, sdk] = [resolveJdk(env), resolveSdk(env)];
  return {
    ...process.env,
    ...(jdk ? { JAVA_HOME: jdk } : {}),
    // Gradle refuses to run when the two differ.
    ...(sdk ? { ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk } : {}),
  };
}

/** The part of a Gradle log that says what is wrong, or its end. */
export function gradleError(log) {
  const said = /\* What went wrong:\r?\n([\s\S]*?)(?:\r?\n\* Try:|$)/.exec(log)?.[1];
  return (said ?? log.trim().split(/\r?\n/).slice(-20).join("\n")).trim();
}

// Clears earlier output, so an old app can never be taken for a new one, and prepares the call.
// Gradle writes to `log`, a file: a helper process that Gradle leaves behind would keep a pipe open
// and hang this one.
function prepare({ android, task, log, env, scrub, vars = {}, keep = [] }) {
  const outputs = join(android, "app/build/outputs");
  removeTree(outputs);
  // By its full path: Windows does not find a bare gradlew.bat, and refuses to look in the folder.
  const wrapper = resolve(android, process.platform === "win32" ? "gradlew.bat" : "gradlew");
  if (process.platform !== "win32") chmodSync(wrapper, 0o755); // lost when added on Windows
  const home = resolve(android, "../..");
  const noted = buildFile(home);
  mkdirSync(dirname(noted), { recursive: true });
  const fd = openSync(log, "w");
  // sdkDownload=false: a missing SDK part is an error, not a silent download.
  const args = [task, "--no-daemon", "-Pandroid.builder.sdkDownload=false"];
  // Kotlin compiles in a helper that lives on for hours and would keep the secrets in its environment.
  if (keep.length) args.push("-Pkotlin.compiler.execution.strategy=in-process");
  return {
    call: [
      wrapper,
      [...args, "--init-script", initScript()],
      {
        cwd: android,
        stdio: ["ignore", fd, fd],
        env: { ...androidEnv(env), PLAYDREAMS_BUILD_FILE: noted, ...vars },
        keepEnv: keep,
        scrub,
      },
    ],
    home,
    outputs,
    hide: keep
      .filter((k) => /PASSWORD$/.test(k))
      .map((k) => vars[k])
      .filter(Boolean),
    done() {
      closeSync(fd);
      forgetBuild(noted);
    },
  };
}

// `hide` holds values that are never shown, whatever Gradle or a plugin printed.
function collect({ status, error }, { outputs, type, to, log, hide }) {
  if (status !== 0) {
    let said = error?.message ?? gradleError(readFileSync(log, "utf8"));
    for (const value of hide) said = said.replaceAll(value, "***");
    refuse(`the Android build failed:\n${said}`);
  }
  let made = [];
  try {
    made = readdirSync(outputs, { recursive: true }).filter((f) => String(f).endsWith(type));
  } catch {
    /* no output folder: nothing was made */
  }
  if (made.length !== 1)
    refuse(
      `Gradle reported success, but made ${made.length || "no"} ${type} files where one was expected${made.length ? `: ${made.join(", ")}` : ""}`,
    );
  renameSync(join(outputs, String(made[0])), to);
}

/** Run `task` and move the one file it made to `to`. `keep` names the secrets Gradle may have. */
export function gradleApp({ type, to, run = spawnSyncCmd, ...opts }) {
  const p = prepare(opts);
  let r;
  try {
    r = run(...p.call);
  } finally {
    p.done();
  }
  collect(r, { ...p, type, to, log: opts.log });
}

/** The same, but `stopped` (a promise) ends it early, with every process it started. */
export async function gradleAppUntil({ type, to, stopped, start = spawnCmd, ...opts }) {
  const p = prepare(opts);
  let r;
  try {
    const child = start(...p.call);
    const ended = new Promise((done) => {
      child.on("error", (error) => done({ status: 1, error }));
      child.on("exit", (status) => done({ status }));
    });
    const identity = child.pid ? readIdentity(child.pid) : null;
    r = await Promise.race([ended, stopped.then(() => null)]);
    if (!r) {
      // The building process first: once its parent has ended, nothing else leads to it.
      await endBuild(p.home);
      if (child.exitCode === null) await closeLease({ pid: child.pid, identity: await identity });
      await Promise.race([ended, new Promise((r) => setTimeout(r, END_MS).unref())]);
      refuse("the build was stopped");
    }
  } finally {
    p.done();
  }
  collect(r, { ...p, type, to, log: opts.log });
}
