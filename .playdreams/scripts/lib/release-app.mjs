// The rules for an app that goes to players, on the finished AAB or APK itself. Everything the debug
// rules ask (app-rules.mjs), and: signed with the upload key and nothing else, the right version, no
// debugging switched on, and no `server` settings, which only a live run has.
// Three callers: Gradle (playdreams.gradle), `mobile-release.mjs release`, and the release gates.
import { readAabEntriesBytes } from "../audit-package-io.mjs";
import { findAll, notOff } from "../manifest-xml.mjs";
import { aabHttpFiles, readAabManifest, readAabSigners } from "./aab-read.mjs";
import { apkHttpFiles, apkTools, readApkManifest, readApkSigners } from "./apk-read.mjs";
import { entryRows, manifestRows, result, row, secretRow, webAccessRow } from "./app-rules.mjs";
import { uploadCertificate } from "./capacitor-checks.mjs";
import { spawnSync } from "./env-child.mjs";
import { timeLimits } from "./time-limits.mjs";
import { MAX_VERSION_CODE } from "./version-code.mjs";

const DEBUG_DN = /CN=Android Debug(,|$)/;
const ask = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: timeLimits().startMs,
    input: "",
    maxBuffer: 1 << 26,
    ...opts,
  });

function signerRow({ status, reason, signers }, upload) {
  const r = row("signer");
  if (status === "fail") return r.fail(`the signature is not valid: ${reason}`);
  if (status !== "pass") return r.unknown(`the signature could not be checked: ${reason}`);
  if (!upload.sha256)
    return r.unknown(
      `the signer was not compared with your upload key: ${upload.problem ?? "no upload key is set up"}`,
    );
  if (signers.length === 1 && signers[0].sha256 === upload.sha256)
    return r.pass("signed with your upload key");
  return r.fail(
    signers.some((s) => DEBUG_DN.test(s.dn ?? ""))
      ? "signed with Android's debug key, not with your upload key"
      : `not signed with your upload key but with ${signers.map((s) => s.dn).join(" and ")}`,
  );
}

function versionRows({ manifest }, { version, code, least = 0, most = Number.POSITIVE_INFINITY }) {
  const [name, number] = [row("version-name"), row("version-code")];
  const has = manifest.attrs["android:versionName"];
  const got = Number(manifest.attrs["android:versionCode"]);
  // Android puts versionCodeMajor in front of the code, which would make it another number.
  const major = notOff(manifest.attrs, ["android:versionCodeMajor"]);
  const real = Number.isInteger(got) && got > 0 && got <= MAX_VERSION_CODE;
  return [
    has === version
      ? name.pass(`version ${has}`)
      : name.fail(`the version is ${has ?? "missing"}, but release.json says ${version}`),
    major.length
      ? number.fail(`the version code has an extra part, ${major[0]}`)
      : !real
        ? number.fail(`the version code is ${manifest.attrs["android:versionCode"] ?? "missing"}`)
        : got < least
          ? number.fail(`the version code is ${got}, below ${least}, which this app already used`)
          : got > most
            ? number.fail(
                `the version code is ${got}, above ${most}: the owner has not confirmed so high a number. mobile-release.mjs release asks for it`,
              )
            : code === undefined
              ? number.warn(
                  `version code ${got} was not compared: the harness did not start this build`,
                )
              : got === code
                ? number.pass(`version code ${got}`)
                : number.fail(
                    `the version code is ${got}, not ${code}, which this build was given`,
                  ),
  ];
}

function debugRow({ manifest }, entries) {
  const r = row("no-debugging");
  const app = findAll(manifest, "application")[0]?.attrs ?? {};
  let config = {};
  try {
    const bytes = entries.find((e) => e.name === "assets/capacitor.config.json").bytes;
    config = JSON.parse(bytes.toString("utf8"));
  } catch {
    /* entryRows reports it */
  }
  const on = [
    ...notOff(app, ["android:debuggable", "android:testOnly"]).map((a) => `${a} in the manifest`),
    // Anything written there but false: Capacitor may read other values as true.
    [config, config?.android].some((c) => (c?.webContentsDebuggingEnabled ?? false) !== false) &&
      "webContentsDebuggingEnabled in capacitor.config.json",
  ].filter(Boolean);
  return on.length
    ? r.fail(`debugging is on, or not plainly off: ${on.join(", ")}`)
    : r.pass("debugging is off");
}

// One module, "base", is what a Capacitor project makes and what the checks below read. Another one
// could be installed with the app or later, so it is refused, as is anything else at the top.
const TOP = new Set(["base", "META-INF", "BUNDLE-METADATA", "BundleConfig.pb"]);
function modulesRow(names) {
  const r = row("modules");
  const other = [...new Set(names.map((n) => n.split("/")[0]))].filter((n) => !TOP.has(n));
  return other.length
    ? r.fail(`the bundle has parts that a game of this lane does not have: ${other.join(", ")}`)
    : r.pass("one module, the app itself");
}

const readers = {
  aab: async ({ file, env, run, dump }) => {
    const all = readAabEntriesBytes(file, { match: () => true });
    const names = all.map((e) => e.name);
    const entries = all
      .filter((e) => /^base\/(assets|lib|res)\//.test(e.name))
      .map((e) => ({ ...e, name: e.name.slice("base/".length) }));
    return {
      entries,
      http: (ref) => aabHttpFiles({ ref, entries: all }),
      signers: readAabSigners({ file, names, env, run }),
      extra: modulesRow(names),
      read: await readAabManifest({ file, env, dump }),
    };
  },
  apk: async ({ file, env, run }) => {
    const tools = apkTools(env);
    const entries = readAabEntriesBytes(file, { match: (n) => /^(assets|lib|res)\//.test(n) });
    if (tools.problem) {
      const problem = { status: "unverifiable", reason: tools.problem, signers: [] };
      return { entries, signers: problem, read: tools };
    }
    return {
      entries,
      http: (ref) => apkHttpFiles({ ref, file, entries, tools, run }),
      signers: readApkSigners({ file, tools, run, only: true }),
      read: readApkManifest({ file, tools, run }),
    };
  },
};

/**
 * Check a release AAB or APK. `version` and `appId` come from release.json. `code` is the version code
 * the build was given, `least` and `most` the limits for it, and `files` the web build's file list:
 * without `code` and `files`, those two rows say that they were not compared. → { status, rows, manifest, entries }
 */
export async function verifyReleaseApp({
  file,
  appId,
  version,
  code,
  least,
  most,
  files,
  env,
  secrets,
  run = ask,
  dump,
}) {
  let app;
  try {
    app = await readers[/\.aab$/i.test(file) ? "aab" : "apk"]({ file, env, run, dump });
  } catch (e) {
    return result([row("file").fail(`the app cannot be read (${e.message})`)]);
  }
  const { read, entries } = app;
  const checked = result([
    signerRow(app.signers, uploadCertificate({ env, run })),
    ...(app.extra ? [app.extra] : []),
    secretRow({ file, secrets, release: true }),
    ...(read.problem
      ? [row("app-id").unknown(read.problem)]
      : [
          ...manifestRows(read, appId),
          ...versionRows(read, { version, code, least, most }),
          debugRow(read, entries),
          webAccessRow(read, app.http),
        ]),
    ...entryRows(entries, { files, release: true }),
  ]);
  return { ...checked, manifest: read.manifest, entries };
}
