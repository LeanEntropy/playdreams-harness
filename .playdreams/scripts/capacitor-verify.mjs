// Checks a finished Android app of a JS game: the file itself, not what went into it.
//
//   node .playdreams/scripts/capacitor-verify.mjs --id <id>              # the newest debug build again
//   node .playdreams/scripts/capacitor-verify.mjs --id <id> --release    # the newest release again
//   node .playdreams/scripts/capacitor-verify.mjs --file <aab|apk> --project <release/<id>/mobile>
//
// `mobile-release.mjs debug` and `release` run these checks on every build, before they keep the file.
// Every app: signed; no known secret value in any file inside; the right app ID, target and game
// category; exactly the web build it was made from; no service worker; its own files instead of a web
// address; no unencrypted http and no access to the local network, which only a live run needs.
// A debug app must not be signed with the upload key. A release must be, and nothing else may have
// signed it; its version must be right, debugging off, and there may be no "server" settings.
//
// --file is what the Android project's own Gradle rules call for every release build, also from Android
// Studio. What it finds is a warning there, and so is a check it could not make because the harness did not
// start the build. Only a password or key inside the app fails the build: the app is set aside until the
// user allows it (secret-in-build.mjs).
// --root <dir> is the project, --dir <folder> its release folder.
//
// Exit codes: 0 passed, 1 failed, 2 could not be checked, 3 there is no such build yet.
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { readAabEntriesBytes } from "./audit-package-io.mjs";
import { capacitorHome } from "./capacitor-release-io.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { pageSizeReport } from "./lib/android-page-size.mjs";
import { apkHttpFiles, apkTools, readApkManifest, readApkSigners } from "./lib/apk-read.mjs";
import {
  entryRows,
  keptVerdict,
  manifestRows,
  renderRows,
  result,
  row,
  rowProblems,
  secretRow,
  UNIT,
  verifyVerdict,
  webAccessRow,
} from "./lib/app-rules.mjs";
import { uploadCertificate } from "./lib/capacitor-checks.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { resolveEnv } from "./lib/env-layers.mjs";
import { listBuilds } from "./lib/js-release-builds.mjs";
import { runReleaseCli } from "./lib/js-release-cli.mjs";
import { loadRelease, RELEASE_DIR } from "./lib/js-release-config.mjs";
import { verifyReleaseApp } from "./lib/release-app.mjs";
import { releaseSecrets } from "./lib/release-scan.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { webSecrets } from "./lib/web-secrets.mjs";
import { sha256File } from "./release-verify-core.mjs";
import { absent, report, verdict } from "./verdict.mjs";

export { renderRows, verifyVerdict };

const TOOL = "capacitor-verify";
const DEBUG_DN = /(^|, )CN=Android Debug(,|$)/;

const ask = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: timeLimits().startMs,
    input: "",
    maxBuffer: 1 << 26,
    ...opts,
  });

function signerRow({ file, tools, env, run }) {
  const r = row("signer");
  const { status, reason, signers } = readApkSigners({ file, tools, run });
  if (status === "fail") return r.fail(`the signature is not valid: ${reason}`);
  if (status !== "pass") return r.unknown(`the signature could not be checked: ${reason}`);
  const upload = uploadCertificate({ env, run });
  if (signers.some((s) => s.sha256 === upload.sha256))
    return r.fail(
      "this debug app is signed with your upload key. Remove the signing setting from the debug build type in mobile/android/app/build.gradle",
    );
  if (signers.every((s) => DEBUG_DN.test(s.dn ?? "")) || upload.sha256)
    return r.pass("signed, and not with the upload key");
  return r.warn(
    `signed with a key of its own (${signers[0].dn}). It was not compared with the upload key: ${upload.problem ?? "none is set up"}`,
  );
}

/**
 * Check a debug APK. `files` is the web build's file list, `live` a live-reload build.
 * → { status, rows: [{ id, status, text, optional }] }. A row that is `optional` and unverifiable is a
 * warning; any other row that could not be checked makes the whole result unverifiable.
 */
export function verifyDebugApk({ file, appId, files, live = false, env, secrets, run = ask }) {
  const tools = apkTools(env);
  if (tools.problem) return result([row("tools").unknown(tools.problem)]);
  let entries;
  try {
    entries = readAabEntriesBytes(file, { match: (n) => /^(assets|lib|res)\//.test(n) });
  } catch (e) {
    return result([row("file").fail(`the app cannot be read (${e.message})`)]);
  }
  const read = readApkManifest({ file, tools, run });
  return result([
    signerRow({ file, tools, env, run }),
    secretRow({ file, secrets }),
    ...(read.problem ? [row("app-id").unknown(read.problem)] : manifestRows(read, appId)),
    ...(read.problem || live
      ? []
      : [webAccessRow(read, (ref) => apkHttpFiles({ ref, file, entries, tools, run }))]),
    ...entryRows(entries, { files, live }),
  ]);
}

async function check({ root, id, dir, release }) {
  const { config, home } = loadRelease(root, id, { dir });
  const [folder] = listBuilds(home, release ? "android" : "debug");
  const kind = release ? "release" : "debug build";
  if (!folder) return report(TOOL, absent(`"${id}" has no ${kind} yet`, { unit: UNIT }));
  let kept;
  try {
    kept = JSON.parse(readFileSync(join(folder, "verdict.json"), "utf8"));
  } catch (e) {
    const reason = `${folder} has no readable verdict.json (${e.message})`;
    return report(TOOL, verdict({ status: "fail", reason }));
  }
  const file = join(folder, kept.file);
  if (!existsSync(file) || sha256File(file) !== kept.sha256) {
    const reason = `${file} is not the app that was built: it is missing or was changed`;
    return report(TOOL, verdict({ status: "fail", reason }));
  }
  const env = resolveEnv({ root, warn: () => {} });
  const all = {
    file,
    appId: config.mobile?.appId,
    files: kept.files,
    env: env.env,
    secrets: releaseSecrets(env),
  };
  // The version it was built with: release.json may already name the next one.
  const { version, versionCode: code } = kept;
  const r = release ? await verifyReleaseApp({ ...all, version, code }) : verifyDebugApk(all);
  console.log(renderRows(r));
  return report(TOOL, verifyVerdict(r, { subject: basename(folder), detail: file }));
}

// Called by playdreams.gradle, on the file that Gradle has just signed.
async function checkFile({ file, project }) {
  const { id, dir, root } = capacitorHome(project);
  const { config } = loadRelease(root, id, { dir });
  const appId = config.mobile?.appId;
  const env = resolveEnv({ root, warn: () => {} });
  const warn = (text) => console.log(`[${TOOL}] WARNING: ${text}`);
  // Set by mobile-release.mjs release, which looks for secrets itself and knows what the user allowed.
  const given = process.env.PLAYDREAMS_VERSION_CODE;
  if (!given) {
    const secrets = webSecrets({
      root,
      sourceDir: resolve(project),
      mobile: resolve(project),
      platform: "android",
      warn,
      result: env,
    });
    secrets.app(resolve(file));
    secrets.done();
  }
  const r = await verifyReleaseApp({
    file: resolve(file),
    appId,
    least: (config.mobile?.versionCodeLast ?? 0) + 1,
    version: config.version,
    code: given ? Number(given) : undefined,
    env: env.env,
    secrets: releaseSecrets(env),
  });
  console.log(renderRows(r));
  const findings = rowProblems(r.rows).map((f) => f.text);
  const pages = pageSizeReport(resolve(file), "capacitor");
  if (pages.warning) findings.push(pages.warning);
  if (pages.note) console.log(`[${TOOL}] ${pages.note}`);
  for (const text of findings) warn(text);
  return report(TOOL, keptVerdict(r, findings, { subject: basename(file), detail: file }));
}

export const run = (argv) =>
  runReleaseCli({
    tool: TOOL,
    argv,
    spec: { values: ["id", "dir", "root", "file", "project"], booleans: ["release"] },
    main: ({ flags, positional, refuse }) => {
      if (positional.length) return refuse(`unexpected "${positional.join(" ")}"`);
      if (flags.file || flags.project)
        return flags.file && flags.project && !flags.id
          ? checkFile(flags)
          : refuse("--file and --project go together, without --id");
      return flags.id ? check({ dir: RELEASE_DIR, ...flags }) : refuse("--id is missing");
    },
  });

if (isEntrypoint(import.meta.url)) process.exitCode = await run(process.argv.slice(2));
