// The rules every finished app of a JS game has to pass, debug or release, one row each:
//   { id, status, text, optional }, with verdict.mjs statuses.
// A row that is `optional` and could not be checked is a warning; any other one that could not be
// checked makes the whole result unverifiable. Entry names are an APK's (`assets/...`, `lib/...`): the
// caller takes an AAB's `base/` off first.
import { createHash } from "node:crypto";
import { isGameCategory } from "../android-large-screen.mjs";
import { findAll, notOff } from "../manifest-xml.mjs";
import { MARK, verdict } from "../verdict.mjs";
import { RANK } from "./build-findings.mjs";
import { MANIFEST_LINK, WORKER } from "./mobile-shell.mjs";
import { scanLine, scanZip } from "./release-scan.mjs";

export const UNIT = "check(s)";
const MIN_TARGET = 36; // Google Play's floor since 2026-08-31
const PUBLIC = "assets/public/";
const ADDED = new Set(["cordova.js", "cordova_plugins.js"]); // by Capacitor's sync

export const row = (id) => ({
  pass: (text) => ({ id, status: "pass", text }),
  fail: (text) => ({ id, status: "fail", text }),
  unknown: (text) => ({ id, status: "unverifiable", text }),
  // Not checked, and that does not stop the build. It is always shown.
  warn: (text) => ({ id, status: "unverifiable", text, optional: true }),
});

const LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK";
const HTTP_OFF_SINCE = 28; // apps for older Android may use http unless they say otherwise
const PERMISSIONS = ["uses-permission", "uses-permission-sdk-23", "uses-permission-sdk-m"];
const attrsOf = (manifest) => findAll(manifest, "application")[0]?.attrs ?? {};
const targetOf = (manifest) =>
  Number(findAll(manifest, "uses-sdk")[0]?.attrs["android:targetSdkVersion"]);

/**
 * What only a live run may have: permission for unencrypted http, and for the local network.
 * `http(ref)` names the files of the app that allow http (its network security config), and gives a
 * problem when the file that `ref` names cannot be read: { files, problem }. Such a file counts even when
 * the manifest says that http is off, because newer Android follows the file.
 */
export function webAccessRow({ manifest }, http) {
  const r = row("web-access");
  const app = attrsOf(manifest);
  const ref = app["android:networkSecurityConfig"];
  const { files, problem } = http(ref);
  const target = targetOf(manifest);
  const old = !(target >= HTTP_OFF_SINCE);
  const asks = PERMISSIONS.flatMap((tag) => findAll(manifest, tag))
    .map((p) => p.attrs["android:name"])
    .find((name) => name === LOCAL_NETWORK || !name || name.startsWith("@"));
  const on = notOff(app, ["android:usesCleartextTraffic"]);
  const wrong = [
    on.length && `allows unencrypted http, or does not plainly forbid it (${on[0]})`,
    old &&
      (ref !== undefined || app["android:usesCleartextTraffic"] === undefined) &&
      `allows unencrypted http, which is the default for Android API ${target || "unknown"}`,
    // A release APK has short made-up file names, so the setting has to be named too.
    files.length &&
      `allows unencrypted http in a network security file (android:networkSecurityConfig): ${files.join(", ")}`,
    problem && `has android:networkSecurityConfig="${ref}", which cannot be read (${problem})`,
    asks !== undefined && `asks for the local network (${asks || "a permission without a name"})`,
  ].filter(Boolean);
  return wrong.length
    ? r.fail(
        `the app ${wrong.join(" and ")}. Only a live run needs that. Take it out of the Android project, or out of the plugin that adds it`,
      )
    : r.pass("no unencrypted http, no local network");
}

export function manifestRows({ manifest }, appId) {
  const [app, target, game] = [row("app-id"), row("target"), row("game")];
  const id = manifest.attrs.package;
  const sdk = targetOf(manifest);
  const category = attrsOf(manifest)["android:appCategory"];
  return [
    id === appId
      ? app.pass(`app ID ${id}`)
      : app.fail(`the app ID is ${id}, but release.json says ${appId}`),
    sdk >= MIN_TARGET
      ? target.pass(`targets Android API ${sdk}`)
      : target.fail(`targets Android API ${sdk || "unknown"}; ${MIN_TARGET} or higher is needed`),
    isGameCategory(category)
      ? game.pass("marked as a game")
      : game.fail(
          'not marked as a game, so tablets ignore its orientation. Add android:appCategory="game" to <application> in AndroidManifest.xml',
        ),
  ];
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Whatever the phone would load must be what the web build made: nothing stale, missing or extra.
function siteRow(entries, files) {
  const r = row("game-files");
  const packed = new Map(
    entries
      .filter((e) => e.name.startsWith(PUBLIC) && !e.name.endsWith("/"))
      .map((e) => [e.name.slice(PUBLIC.length), sha256(e.bytes)]),
  );
  if (!packed.size) return r.fail("there is no game in the app");
  if (!files) return r.warn("the game's files were not compared: there is no web build at hand");
  const wrong = files
    .filter((f) => packed.get(f.path) !== f.sha256)
    .map((f) => `${packed.has(f.path) ? "changed" : "missing"}: ${f.path}`);
  const known = new Set(files.map((f) => f.path));
  for (const path of packed.keys())
    if (!known.has(path) && !ADDED.has(path)) wrong.push(`extra: ${path}`);
  return wrong.length
    ? r.fail(`the game in the app is not the one that was built. ${wrong.slice(0, 5).join("; ")}`)
    : r.pass(`holds the game as it was built (${files.length} files)`);
}

const hasSettings = (o) => !!o && (typeof o !== "object" || Object.keys(o).length > 0);

export function entryRows(entries, { files, live, release }) {
  const find = (name) => entries.find((e) => e.name === name)?.bytes.toString("utf8");
  const [offline, server, cpu] = [row("no-worker"), row("own-files"), row("cpu")];
  const html = find(`${PUBLIC}index.html`) ?? "";
  const web =
    find(PUBLIC + WORKER) !== undefined ||
    MANIFEST_LINK.test(html) ||
    html.includes(`serviceWorker.register("./${WORKER}")`);
  const libs = entries.map((e) => /^lib\/([^/]+)\/.+\.so$/.exec(e.name)?.[1]).filter(Boolean);
  let url;
  let settings;
  try {
    settings = JSON.parse(find("assets/capacitor.config.json")).server;
    url = settings?.url ?? null;
  } catch {
    /* reported below */
  }
  const loads =
    url === undefined
      ? server.fail("assets/capacitor.config.json is missing or cannot be read")
      : url && !live
        ? server.fail(`the app loads ${url} instead of its own files`)
        : release && hasSettings(settings)
          ? server.fail(
              'the app has "server" settings in capacitor.config.json, which are for development. Remove them',
            )
          : server.pass(url ? `live run: loads ${url}` : "loads its own files");
  return [
    ...(live ? [] : [siteRow(entries, files)]),
    web
      ? offline.fail(
          "the app has the web version's service worker, which can keep an old version alive",
        )
      : offline.pass("no service worker"),
    loads,
    !libs.length || libs.includes("arm64-v8a")
      ? cpu.pass(libs.length ? "has 64-bit native code" : "no native code, so it runs on any phone")
      : cpu.fail(`has native code only for ${[...new Set(libs)].join(", ")}, not for arm64-v8a`),
  ];
}

export function secretRow({ file, secrets, release }) {
  const r = row("secrets");
  const scan = scanZip({ file, secrets });
  const password = "GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD";
  if (release && secrets.tooShort.includes(password))
    return r.fail(
      `the upload key's password (${password}) is too short to look for in the app. Change it with keytool -storepasswd to at least 8 characters`,
    );
  // `secret`: it was read completely, and holds one. The build and the upload ask the user about that
  // (lib/build-secrets.mjs), so it is not a failed check as well.
  if (scan.status === "fail")
    return {
      ...r.fail(scanLine(scan)),
      ...(scan.findings.length && !scan.problems.length ? { secret: true } : {}),
    };
  if (scan.status === "pass") return r.pass(scanLine(scan));
  // A release always has the key's password to look for. Without it nothing was really checked.
  return release ? r.unknown(scanLine(scan)) : r.warn(scanLine(scan));
}

/** What did not pass, as findings for a build that is kept: { rank, text }. */
export const rowProblems = (rows) =>
  rows
    .filter((r) => r.status !== "pass" && !r.optional && !r.secret)
    .map((r) => ({ rank: r.status === "fail" ? RANK.ship : RANK.unchecked, text: r.text }));

/** The verdict of a build that was kept: how many warnings go with it, or the checks it passed. */
export const keptVerdict = (checked, findings, { subject, detail }) =>
  findings.length
    ? verdict({
        status: "pass",
        checked: 1,
        of: 1,
        unit: "app(s) built",
        subject,
        detail: `with ${findings.length} warning(s): ${detail}`,
      })
    : verifyVerdict(checked, { subject, detail });

export function result(rows) {
  const has = (status) => rows.some((r) => r.status === status && !r.optional);
  return { status: has("fail") ? "fail" : has("unverifiable") ? "unverifiable" : "pass", rows };
}

/** The result as lines for a person, and as one verdict. */
export const renderRows = (r) => r.rows.map((x) => `  ${MARK[x.status]} ${x.text}`).join("\n");
export function verifyVerdict({ status, rows }, extra = {}) {
  const checked = rows.filter((r) => r.status !== "unverifiable").length;
  const bad = rows.filter((r) => r.status === status && !r.optional).map((r) => r.text);
  const all = { status, checked, of: rows.length, unit: UNIT, ...extra };
  return verdict(status === "pass" ? all : { ...all, detail: undefined, reason: bad.join("; ") });
}
