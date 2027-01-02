// The work behind android-template-replace.mjs: what did the project change in android/build, and put
// the running Godot's template in its place. Changes are listed, never merged; the old folder is kept.
import nodeFs from "node:fs";
import path from "node:path";
import { listAabEntries, readAabEntriesBytes } from "../audit-package-io.mjs";
import { exportTemplatesDir, selfContainedTemplatesDir } from "../preflight.mjs";
import { listTree, unzipTo } from "./zip-file.mjs";

// What Godot and Gradle write there themselves, in the old layout and in 4.8's (dataLib/).
const WRITTEN = [
  /^(?:[\w-]+\/)?(?:build|\.gradle|\.kotlin|\.cxx|\.idea)\//,
  /^(?:\.gdignore|local\.properties)$/,
  /^(?:(?:dataLib|assetPackInstallTime)\/)?src\/main\/assets\//,
  /^(?:dataLib\/)?src\/(?:debug|release)\/AndroidManifest\.xml$/,
  /(?:^|\/)res\/values[^/]*\/(?:godot_project_name_string|themes)\.xml$/,
  /(?:^|\/)res\/(?:mipmap|drawable)[^/]*\/(?:icon\w*|themed_icon|splash\w*)\.(?:webp|png|xml)$/,
];
export const NOT_COMPARED =
  "Not compared, because Godot and Gradle write them: build and .gradle folders, the exported game files, the app name, themes.xml, icons, splash images and the debug and release manifests.";

const written = (f) => WRITTEN.some((re) => re.test(f));

/** Where the templates of this Godot program are: beside a portable one, else the usual place. `env`: resolved. */
export function templatesDir(
  godot,
  { env, platform = process.platform, existsFn = nodeFs.existsSync },
) {
  const own = { ...env, GODOT_BIN: godot };
  if (env.GODOT_EXPORT_TEMPLATES || selfContainedTemplatesDir(godot, existsFn))
    return exportTemplatesDir(own, platform, existsFn);
  if (!["win32", "darwin"].includes(platform) && env.XDG_DATA_HOME)
    return path.join(env.XDG_DATA_HOME, "godot", "export_templates");
  return exportTemplatesDir(own, platform, existsFn);
}

const text = (b) => (b.includes(0) ? null : b.toString("utf8").replaceAll("\r\n", "\n"));
const equal = (a, b) => a.equals(b) || (text(a) !== null && text(a) === text(b));

/** The project's files against a stock zip: { changed, added, removed, libs }. Line endings do not count. */
export function compareTemplate(build, zip) {
  const stock = listAabEntries(zip).filter((n) => !n.endsWith("/") && !written(n));
  const mine = listTree(build).filter((n) => !written(n));
  const [inStock, inMine] = [new Set(stock), new Set(mine)];
  const changed = readAabEntriesBytes(zip, { match: (n) => inStock.has(n) && inMine.has(n) })
    .filter(({ name, bytes }) => !equal(nodeFs.readFileSync(path.join(build, name)), bytes))
    .map((e) => e.name)
    .sort();
  const extra = mine.filter((n) => !inStock.has(n));
  return {
    changed,
    added: extra.filter((n) => !n.startsWith("libs/")),
    libs: extra.filter((n) => n.startsWith("libs/")),
    removed: stock.filter((n) => !inMine.has(n)).sort(),
  };
}

/** Is `build` this template, untouched? The names first: they tell most versions apart at no cost. */
export function isTemplateOf(build, zip) {
  const names = listAabEntries(zip).filter((n) => !n.endsWith("/") && !written(n));
  if (!names.every((n) => nodeFs.existsSync(path.join(build, n)))) return false;
  const d = compareTemplate(build, zip);
  return !d.changed.length && !d.added.length;
}

/** Where the new template wants a file of the old one, when that is another place; else null. */
export function newPlace(file, entries) {
  if (entries.includes(file)) return null;
  const inMain = file.replace(/^src\/main\//, "");
  const moved = `dataLib/src/main/${inMain}`;
  if (entries.includes(moved)) return moved;
  const top = /^(?:res|java|AndroidManifest\.xml)(?=\/|$)/.exec(inMain)?.[0];
  return top && entries.some((n) => n.startsWith(`dataLib/src/main/${top}`)) ? moved : null;
}

function freeName(android, version, fs) {
  const base = path.join(android, `build-${version ?? "old"}`);
  for (let n = 1; ; n++) {
    const p = n === 1 ? base : `${base}-${n}`;
    if (!fs.existsSync(p)) return p;
  }
}

const ignoreFile = (dir, fs) => {
  const p = path.join(dir, ".gdignore"); // so that Godot does not import what is in it
  if (!fs.existsSync(p)) fs.writeFileSync(p, "\n");
};

/**
 * Put the template of `running` into android/build. .build_version is written last: until then Godot
 * refuses to export and the command can be run again. → the kept old folder, or null when there was none.
 */
export async function swapTemplate({ project, running, installed, zip, fs = nodeFs }) {
  const android = path.join(project, "android");
  const build = path.join(android, "build");
  const fresh = path.join(android, "build.new"); // ours alone: left by an interrupted run at most
  fs.rmSync(fresh, { recursive: true, force: true });
  try {
    fs.mkdirSync(fresh, { recursive: true });
    ignoreFile(fresh, fs);
    await unzipTo(zip, fresh);
    if (!fs.existsSync(path.join(fresh, "build.gradle")))
      throw new Error(`${zip} holds no build.gradle`);
    const gradlew = path.join(fresh, "gradlew");
    if (fs.existsSync(gradlew)) fs.chmodSync(gradlew, 0o755);
  } catch (e) {
    fs.rmSync(fresh, { recursive: true, force: true });
    throw e;
  }
  let kept = null;
  if (fs.existsSync(build)) {
    kept = freeName(android, installed, fs);
    ignoreFile(build, fs);
    fs.renameSync(build, kept);
  }
  try {
    fs.renameSync(fresh, build);
  } catch (e) {
    if (kept) fs.renameSync(kept, build);
    throw e;
  }
  try {
    writeVersion(project, running, fs);
  } catch (e) {
    throw Object.assign(e, { placed: true });
  }
  return kept;
}

export const writeVersion = (project, running, fs = nodeFs) =>
  fs.writeFileSync(path.join(project, "android", ".build_version"), `${running}\n`);
