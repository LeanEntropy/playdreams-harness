#!/usr/bin/env node
// Build a Unity project for Android or Windows from the command line, and check what came out.
//
//   node unity-build.mjs --project <unityProjectDir> --target android-aab|android-apk|windows
//        --out <new folder> [--profile <Assets/….asset>] [--unity <Unity binary>] [--copy <folder>]
//        [--timeout-ms N] [--no-record]
//
//   --out      must not exist yet, or be empty, so nothing in it can come from an earlier build
//   --profile  the Unity build profile. Needed only when several fit the target and none is the obvious one
//   --copy     the build copy; default .playdreams/var/cache/unity-build/<name>. Give a short path if
//              a tool complains about long paths
//   --unity    defaults to UNITY_EDITOR (.env or the environment)
//   --no-record  do not record the two .aab checks for the release rules
//
// The game folder is never written: Unity changes the project it builds, so the build runs in a copy
// (lib/unity-build-copy.mjs) that is kept for the next build. Only saved changes are built.
// The Android format is set in the copy's profile, because Unity ignores the extension.
// An .aab goes through unity-verify-manifest.mjs and unity-audit-package.mjs, and a Windows program is
// started once. What they find is a WARNING and the build is kept: a store upload reads their record.
// Only a password or key inside stops a build, until the user allows it (secret-in-build.mjs).
// Exit (verdict.mjs EXIT): 0 built (with or without warnings), 1 failed, 2 unverifiable (usage, a missing
// module or profile, no evidence that Unity built it), 3 blocked (the build copy is in use).
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { resolveJdk } from "./android-toolchain.mjs";
import { readForbiddenRoots } from "./audit-package.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { projectCacheDir } from "./lib/project-tmp.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { launchUnity } from "./lib/unity-batch.mjs";
import {
  checkAndroidFile,
  checkWindowsFolder,
  isPrivateOutput,
  judgeBuildRun,
  startWindows,
} from "./lib/unity-build-check.mjs";
import { isInside, syncBuildCopy } from "./lib/unity-build-copy.mjs";
import {
  chooseProfile,
  findProfiles,
  isDevelopment,
  setAndroidFormat,
  TARGETS,
} from "./lib/unity-build-profile.mjs";
import { unitySecrets } from "./lib/unity-secrets.mjs";
import { repoRoot } from "./paths.mjs";
import { runUnityAuditCli } from "./unity-audit-package.mjs";
import { canonicalProject, detectProjectLock } from "./unity-project-lock.mjs";
import { isUnityProject } from "./unity-release-io.mjs";
import { runUnityManifestCli, verifyUnityManifest } from "./unity-verify-manifest.mjs";
import { EXIT } from "./verdict.mjs";

// A first build imports every asset and compiles C++ for Android.
const TIMEOUT_MS = timeLimits().totalMs;
const FLAGS = ["project", "target", "out", "profile", "unity", "copy", "timeout-ms"];
const USAGE =
  "usage: unity-build.mjs --project <dir> --target android-aab|android-apk|windows --out <new folder> [--profile <asset>] [--unity <Unity binary>] [--copy <folder>] [--timeout-ms N] [--no-record]";
const EXIT_FOR = {
  pass: EXIT.pass,
  fail: EXIT.fail,
  unverifiable: EXIT.unverifiable,
  blocked: EXIT.absent,
};
const STATUS_OF = { [EXIT.pass]: "pass", [EXIT.fail]: "fail" };

const unverifiable = (reason) => ({ status: "unverifiable", reason });

/** Folders that can hold this editor's platform modules (Windows and Linux; macOS, two places). */
export function moduleDirs(unity) {
  const bin = path.dirname(unity);
  return [
    path.join(bin, "Data", "PlaybackEngines"),
    path.resolve(bin, "..", "PlaybackEngines"),
    path.resolve(bin, "..", "..", "..", "PlaybackEngines"),
  ];
}

/** What must be installed first, or null. */
export function missingModule(unity, target) {
  const { module, install } = TARGETS[target];
  if (!existsSync(unity)) return `there is no Unity at ${unity}`;
  const found = moduleDirs(unity)
    .filter((d) => existsSync(d))
    .flatMap((d) => readdirSync(d).map((n) => n.toLowerCase()));
  return found.includes(module.toLowerCase())
    ? null
    : `the module "${install}" is not installed for ${unity}: Unity Hub > Installs > Add modules`;
}

/** The environment for the manifest check, which needs Java: without one, the JDK of Unity's Android module. */
export function javaEnv(unity, env = process.env) {
  if (resolveJdk(env)) return env;
  const jdk = moduleDirs(unity)
    .map((d) => path.join(d, "AndroidPlayer", "OpenJDK"))
    .find((d) => existsSync(d));
  return jdk ? { ...env, JAVA_HOME: jdk } : env;
}

/** The player's file name, from the product name. */
export function productName(settings) {
  const raw = /^ {2}productName: (.*?)\r?$/m.exec(settings)?.[1] ?? "";
  let name = raw.replace(/^'(.*)'$/, "$1").replaceAll("''", "'");
  if (/^".*"$/.test(raw))
    try {
      name = JSON.parse(raw.replace(/\\x([0-9a-f]{2})/gi, "\\u00$1")); // YAML's short form
    } catch {
      /* keep the raw text */
    }
  return (
    name
      .replace(/[<>:"/\\|?*\p{Cc}]/gu, "")
      .replace(/[. ]+$/, "")
      .trim() || "Game"
  );
}

const isEmptyOrNew = (dir) =>
  !existsSync(dir) || (statSync(dir).isDirectory() && !readdirSync(dir).length);

/** Why this build cannot begin, or null. Nothing has been written yet. */
function problemBefore({ project, target, out, copy, unity }) {
  if (!isUnityProject(project))
    return `${project} is not a Unity project (no ProjectSettings/ProjectVersion.txt)`;
  for (const [flag, dir] of [
    ["--out", out],
    ["--copy", copy],
  ])
    if (isInside(project, dir) && path.relative(project, dir).split(path.sep)[0] !== ".playdreams")
      return `${flag} must be outside the game folder`;
  if (isInside(copy, out) || isInside(out, copy))
    return "--out and --copy must be separate folders";
  if (!isEmptyOrNew(out)) return `${out} is not empty: give a new folder, so no old file can count`;
  return missingModule(unity, target);
}

async function checkBundle(aab, { copy, unity, development, record, deps }) {
  const env = javaEnv(unity);
  const manifest = await (deps.manifest ?? runUnityManifestCli)(
    { aab, project: copy, release: !development, record },
    { verifyFn: (file, o) => verifyUnityManifest(file, { ...o, env }) },
  );
  const audit = (deps.audit ?? runUnityAuditCli)({
    aab,
    record,
    forbiddenRoots: readForbiddenRoots(repoRoot(import.meta.url)),
  });
  const of = (code) => STATUS_OF[code] ?? "unverifiable";
  return {
    status: manifest || audit ? "warn" : "pass",
    reason: `manifest check ${of(manifest)}, package check ${of(audit)}`,
    note: `the app's checks did not pass (manifest: ${of(manifest)}, package: ${of(audit)}), see above`,
  };
}

/**
 * Copy, build, check -> { status, reason, file?, notes, warnings }. `root` is the harness project, whose
 * keys are looked for. deps: { launch, lock, start, manifest, audit }.
 */
export async function buildUnity(o) {
  const { project, target, out, copy, unity, timeoutMs, record = true, deps = {} } = o;
  const { root = repoRoot(import.meta.url) } = o;
  const notes = [];
  const warnings = [];
  const warn = (text) => warnings.push(text);
  const end = (v) => ({ ...v, notes, warnings });
  const before = problemBefore(o);
  if (before) return end(unverifiable(before));
  const chosen = chooseProfile(findProfiles(project), target, o.profile);
  if (chosen.error) return end(unverifiable(chosen.error));
  if (chosen.note) notes.push(chosen.note);
  const platform = target === "windows" ? "windows" : "android";
  const secrets = unitySecrets({ root, project, platform, warn });
  const secret = secrets.before();
  if (secret) return end({ status: "fail", reason: secret });
  if (detectProjectLock(project, deps.lock).blocked)
    notes.push("the project is open in Unity: only saved changes are built");
  // The copy is written before the launch, so its own lock is checked here too.
  const busy = existsSync(copy) && detectProjectLock(copy, deps.lock);
  if (busy?.blocked)
    return end({ status: "blocked", reason: `the build copy is in use (pid ${busy.pid})` });

  try {
    notes.push(`build copy: ${copy} (${syncBuildCopy(project, copy).copied} files updated)`);
  } catch (e) {
    return end(unverifiable(`could not prepare the build copy: ${e.message}`));
  }
  const bundle = target === "android-aab";
  const bad = target === "windows" ? null : setAndroidFormat(copy, chosen.rel, bundle);
  if (bad) warn(`${bad}, so the profile's own format is built`);
  const development = isDevelopment(readFileSync(path.join(copy, chosen.rel), "utf8"));
  if (development) notes.push("development build, not for players");

  const settings = readFileSync(
    path.join(copy, "ProjectSettings", "ProjectSettings.asset"),
    "utf8",
  );
  if (target !== "windows" && /^ {2}androidUseCustomKeystore: 0/m.test(settings))
    notes.push("signed with Unity's debug key: fine for testing, Google Play refuses it");
  const file = path.join(out, productName(settings) + TARGETS[target].ext);
  const logFile = `${out}.log`;
  mkdirSync(out, { recursive: true });
  notes.push(`profile: ${chosen.rel}`, `log: ${logFile}`);
  const run = launchUnity({
    unity,
    args: [
      "-batchmode",
      "-quit",
      "-projectPath",
      copy,
      "-activeBuildProfile",
      chosen.rel,
      "-build",
      file,
    ],
    logFile,
    lockPath: copy,
    timeoutMs,
    deps: { spawn: deps.launch, lock: deps.lock },
  });
  const built = judgeBuildRun(run, { timeoutMs });
  if (built.status !== "pass") return end(built);
  for (const n of readdirSync(out).filter(isPrivateOutput)) notes.push(`do not ship: ${n}`);

  // Is it what was asked for? Then it is kept, whatever the checks after that say.
  const made = target === "windows" ? checkWindowsFolder(file) : checkAndroidFile(file, bundle);
  if (made.status !== "pass") return end({ ...made, file });
  const stop = target === "windows" ? secrets.after(out) : secrets.after(file);
  if (stop) return end({ status: "fail", reason: stop });
  const reasons = [made.reason];
  if (target === "windows" || bundle) {
    const v = bundle
      ? await checkBundle(file, { copy, unity, development, record, deps })
      : await (deps.start ?? startWindows)(file, { logFile: `${out}.start.log` });
    if (v.status === "pass") reasons.push(v.reason);
    else warn(v.note ?? v.reason);
  }
  if (bundle && record) secrets.record(file);
  secrets.done();
  return end({ status: "pass", reason: reasons.join("; "), file });
}

/** The default build copy: one folder per project path. */
function defaultCopy(project) {
  const id = createHash("sha256").update(canonicalProject(project)).digest("hex").slice(0, 8);
  return path.join(projectCacheDir("unity-build"), `${path.basename(project)}-${id}`);
}

/** -> { options } or { error }. An unknown or empty flag is an error. */
export function parseArgs(argv, env = process.env) {
  const o = {};
  const rest = argv.filter((a) => a !== "--no-record");
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i].replace(/^--/, "");
    if (!rest[i].startsWith("--") || !FLAGS.includes(name))
      return { error: `unknown argument: ${rest[i]}` };
    if (!rest[i + 1] || rest[i + 1].startsWith("--")) return { error: `--${name} needs a value` };
    o[name] = rest[i + 1];
  }
  for (const k of ["project", "target", "out"]) if (!o[k]) return { error: `--${k} is required` };
  if (!Object.hasOwn(TARGETS, o.target))
    return { error: `--target is ${Object.keys(TARGETS).join(", ")}` };
  const timeoutMs = Number(o["timeout-ms"] ?? TIMEOUT_MS);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0)
    return { error: "--timeout-ms is a number of milliseconds" };
  const unity = o.unity ?? env.UNITY_EDITOR;
  if (!unity) return { error: "no Unity editor: set UNITY_EDITOR, or pass --unity <Unity binary>" };
  const project = path.resolve(o.project);
  return {
    options: {
      project,
      target: o.target,
      out: path.resolve(o.out),
      profile: o.profile ?? null,
      unity,
      copy: o.copy ? path.resolve(o.copy) : defaultCopy(project),
      timeoutMs,
      record: rest.length === argv.length,
    },
  };
}

async function main(argv) {
  loadEnvOrExit(repoRoot(import.meta.url)); // UNITY_EDITOR may live in .env
  const { options, error } = parseArgs(argv);
  if (error) {
    console.error(`${USAGE}\n[unity-build] UNVERIFIABLE: ${error}`);
    process.exit(EXIT.unverifiable);
  }
  const v = await buildUnity(options);
  for (const n of v.notes) console.error(`[unity-build] ${n}`);
  for (const w of v.warnings) console.error(`[unity-build] WARNING: ${w}`);
  if (v.file) console.error(`[unity-build] file: ${v.file}`);
  console.error(`[unity-build] ${v.status.toUpperCase()}: ${options.target}, ${v.reason}`);
  process.exit(EXIT_FOR[v.status]);
}

if (isEntrypoint(import.meta.url)) await main(process.argv.slice(2));
