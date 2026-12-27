// Which of a project's own studio extensions still work with a harness release, and which studio files
// the project has edited. install() calls this, and an update runs the install() of the release it
// installs. So the first dry run already names an incompatible extension, whatever updater the project
// has. It only reads: nothing here stops an install or changes a file.
//
//   checkExtensions({ root, engine, sourceRoot }) -> [{ id, label, layer, api, newest?, problem? }]
//   studioReport({ root, engine, sourceRoot, report, ships }) -> { extensions, kept, merged, error? }
//   studioLines(studioReport) -> lines ([] when there is nothing to say)
//   sayStudio(root, studioReport): prints them, once when the next call for `root` has the same to say
//
// The rules are the plugin's own (server/extensions.mjs). An art-only install has no plugin: the
// import then fails, and there is nothing to check. Awaited up here, because install() is synchronous.
// By address and not by a plain path, so the art-only file set (lib/install-profile.mjs follows
// imports) does not take in half a plugin.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { extensionFolders } from "./studio-extension-folders.mjs";

const STUDIO = ".playdreams/studio-plugins/";
export const VERSIONS_REL = `${STUDIO}characters/schemas/extension-versions.json`;
const LOADER = `${STUDIO}characters/server/extensions.mjs`;
const at = new URL(`../../../${LOADER}`, import.meta.url).href;
const plugin = await import(at).catch(() => null);
const host = await import("../characters-extension-roots.mjs").catch(() => null);

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// Only for an extension the loader accepted: it has checked the size (32 KiB) and refused links.
function apiOf(folder, id) {
  try {
    const { api } = readJson(join(folder, id, "extension.json"));
    return Number.isInteger(api) ? api : null;
  } catch {
    return null;
  }
}

/** Every extension of `engine` in the project, judged by the API numbers that `sourceRoot` supports. */
export function checkExtensions({ root, engine, sourceRoot = root, loader = plugin }) {
  if (!loader || !host) {
    if (existsSync(join(sourceRoot, LOADER)))
      throw new Error("the studio's own check did not load");
    return []; // an art-only install
  }
  const roots = host.extensionRoots(root, engine);
  if (!roots) return [];
  const versions = readJson(join(sourceRoot, VERSIONS_REL));
  // The harness's own layer is the one the release brings, not the one it replaces.
  roots.engine = extensionFolders(sourceRoot, engine).engine;
  return loader.listExtensions(roots, engine, versions).map(({ id, label, layer, problem }) => {
    if (problem) return { id, label, layer, problem };
    const api = apiOf(roots[layer], id);
    const steps = Object.entries(versions.notes ?? {})
      .filter(([n]) => n > api && n <= versions.current)
      .map(([n, note]) => `API ${n}: ${note}`);
    const newest = api < versions.current ? steps.join(" ") || true : undefined;
    return { id, label, layer, api, ...(newest && { newest }) };
  });
}

/** `ships`: whether this install carries the studio at all. `report` is install()'s own. */
export function studioReport({ root, engine, sourceRoot, report = {}, ships = true, loader }) {
  const mine = (...lists) =>
    lists
      .flatMap((l) => l ?? [])
      .filter((p) => p.startsWith(STUDIO))
      .sort();
  const out = {
    extensions: [],
    kept: mine(report.customizedManaged, report.unknownManaged),
    merged: mine(report.keptLocal, report.mergedClean, report.alreadyMerged),
  };
  if (!ships) return out;
  try {
    out.extensions = checkExtensions({ root, engine, sourceRoot, loader });
  } catch (e) {
    out.error = String(e?.message ?? e);
  }
  return out;
}

const short = (rel) => rel.replace(`${STUDIO}characters/`, "");

export function studioLines({ extensions = [], kept = [], merged = [], error } = {}) {
  const lines = [];
  if (error) lines.push(`Studio extensions: not checked (${error})`);
  if (extensions.length) {
    const names = extensions.map((e) => (e.label === e.id ? e.id : `${e.label} (${e.id})`));
    const wide = Math.max(...names.map((n) => n.length));
    lines.push(`Studio extensions: ${extensions.length} checked`);
    extensions.forEach(({ api, newest, problem }, i) => {
      const note = newest
        ? `. A newer API exists, and this one still works.${newest === true ? "" : ` ${newest}`}`
        : "";
      const state = problem ? `needs changes: ${problem}` : `ok, API ${api}${note}`;
      lines.push(`  ${names[i].padEnd(wide)}  ${state}`);
    });
    if (extensions.some((e) => e.problem))
      lines.push(
        "  Your game, your saved values and publishing keep working. Until it is changed, the studio does not show such an extension's settings.",
      );
  }
  for (const [files, what] of [
    [kept, "Kept. The new version goes beside it as <file>.harness-new."],
    [merged, "Kept. No other version is waiting beside it."],
  ])
    if (files.length)
      lines.push(
        `Studio files you edited: ${files.map(short).join(", ")}`,
        `  ${what} A studio extension can usually replace this edit.`,
      );
  return lines;
}

const said = new Map();

/** One update can call install() twice, first to plan its writes. The user reads the lines once. */
export function sayStudio(root, report) {
  const text = studioLines(report).join("\n");
  if (text && text !== said.get(root)) console.log(text);
  said.set(root, text);
}
