// The Art Studio "Ignored folders" setting (spec 2026-11-21 §3, §5): read and write
// `artStudio.ignoredFolders` in the home's .playdreams/config.json. The policy itself (mandatory
// exclusions, defaults, matching) is art-scan-policy.mjs; a write takes effect on the next scan pass
// and the next Gallery read, with no restart (both re-read the config).
//
//   describeIgnoredFolders(home) -> { folders, custom, defaults, mandatory, hint }
//   setIgnoredFolders(home, { add?, remove?, reset? }) -> { folders, added, removed }
//     add/remove: entries (normalised by normalizeFolder; a bad one is refused BAD_FOLDER);
//     reset: back to the defaults. Legacy `artStudio.excludeDirs` entries are folded into the list
//     on the first write, so the list on screen is the whole editable truth from then on.
// Writes go through the config.json lock (withBudgetLock) and tmp + rename, keeping indent and EOL.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_IGNORED,
  ignoredFoldersOf,
  MANDATORY_ANY_DEPTH,
  MANDATORY_NAME_PREFIXES,
  MANDATORY_ROOTS,
  normalizeFolder,
} from "./art-scan-policy.mjs";
import { CONFIG_REL, withBudgetLock } from "./budget-settings.mjs";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
export const FOLDERS_HINT =
  "A name (node_modules) skips that folder anywhere; a path (Game/exports) skips that folder only.";

export function readRaw(home) {
  let text = null;
  try {
    text = readFileSync(join(home, CONFIG_REL), "utf8");
    return { text, cfg: JSON.parse(text) };
  } catch {
    return { text, cfg: null };
  }
}

export function describeIgnoredFolders(home) {
  const { folders, custom } = ignoredFoldersOf(readRaw(home).cfg);
  const mandatory = [
    ...MANDATORY_ANY_DEPTH,
    ...MANDATORY_NAME_PREFIXES.map((p) => `${p}*`),
    ...MANDATORY_ROOTS,
    ".playdreams (except the studio)",
  ];
  return { folders, custom, defaults: [...DEFAULT_IGNORED], mandatory, hint: FOLDERS_HINT };
}

function clean(list, field) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > 50) throw fail(400, "BAD_ARGS", `${field}: a list`);
  return list.map((raw) => {
    const d = normalizeFolder(raw);
    if (!d) throw fail(400, "BAD_FOLDER", `${String(raw).slice(0, 80)} is not a project folder`);
    return d;
  });
}

export function writeConfig(home, text, next) {
  const indent = /\n([ \t]+)"/.exec(text ?? "")?.[1] ?? "  ";
  const eol = (text ?? "\n").includes("\r\n") ? "\r\n" : "\n";
  let body = JSON.stringify(next, null, indent);
  if (eol === "\r\n") body = body.replace(/\n/g, "\r\n");
  const file = join(home, CONFIG_REL);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text === null || /\r?\n$/.test(text) ? `${body}${eol}` : body);
  renameSync(tmp, file);
}

export function setIgnoredFolders(home, { add, remove, reset = false } = {}) {
  const plus = clean(add, "add");
  const minus = new Set(clean(remove, "remove"));
  if (!plus.length && !minus.size && !reset)
    throw fail(400, "BAD_ARGS", "give add, remove or reset");
  return withBudgetLock(home, () => {
    const { text, cfg } = readRaw(home);
    if (text !== null && cfg === null)
      throw fail(409, "BAD_CONFIG", `${CONFIG_REL} does not parse: fix it by hand first`);
    const was = reset ? DEFAULT_IGNORED : ignoredFoldersOf(cfg).folders;
    const kept = was.filter((d) => !minus.has(d));
    const folders = [...new Set([...kept, ...plus])];
    const artStudio = { ...(cfg?.artStudio ?? {}), ignoredFolders: folders };
    delete artStudio.excludeDirs; // folded into the list (ignoredFoldersOf merged it)
    writeConfig(home, text, { ...(cfg ?? {}), artStudio });
    return {
      folders,
      added: folders.filter((d) => !was.includes(d)),
      removed: was.filter((d) => !folders.includes(d)),
    };
  });
}
