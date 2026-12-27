#!/usr/bin/env node
// Set GODOT_BIN without opening .env by hand:
//
//   node .playdreams/scripts/set-godot-bin.mjs "<path to the Godot program>"
//
// Changes that one line of the project's .env and keeps every other byte; no other line is ever
// printed. The program must exist and answer as Godot, and git must ignore the file. The write is the
// Keys page's own (lib/env-file-edit.mjs, lib/env-file-commit.mjs: lock, temp file, rename).
// Exit 0 written, 1 refused (nothing written).
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DOUBLED, versionFromBin } from "./engine-version.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { godotMismatch, mismatchStatusLine } from "./lib/engine-mismatch.mjs";
import {
  assertIgnored,
  createNoClobber,
  readBytes,
  replaceFile,
  tempPathFor,
  withFileLock,
} from "./lib/env-file-commit.mjs";
import { applyEdits } from "./lib/env-file-edit.mjs";
import { EXIT } from "./verdict.mjs";

const USAGE =
  'usage: node .playdreams/scripts/set-godot-bin.mjs "<path to the Godot program>" (changes only GODOT_BIN in .env)';

// The path the user meant: without a pasted "GODOT_BIN=" (once or twice) or quotes around it.
function cleanPath(raw) {
  let p = String(raw ?? "").trim();
  while (DOUBLED.test(p)) p = p.replace(DOUBLED, "");
  return p.replace(/^["']+|["']+$/g, "").trim();
}

function writeLine(root, value, fs) {
  let file = join(root, ".env");
  if (fs.existsSync(file)) file = fs.realpathSync(file); // a linked file stays linked
  const tmp = tempPathFor(file);
  assertIgnored(dirname(file), [file, tmp, `${file}.pd-lock`]);
  withFileLock(file, () => {
    const bytes = readBytes(file, fs);
    const text = bytes?.toString("utf8") ?? "";
    if (bytes && !Buffer.from(text, "utf8").equals(bytes))
      throw new Error(".env is not saved as UTF-8: save it as UTF-8 first");
    const next = applyEdits(text, [{ key: "GODOT_BIN", op: "set", value }], {
      isCustom: () => false,
    }).text;
    if (bytes === null) createNoClobber(file, next, { tmp });
    else if (next !== text) replaceFile(file, next, { tmp });
  });
}

/** → { ok, message }. Nothing is written unless the program is there and is Godot. */
export function setGodotBin({ root, path, execFn, fs = nodeFs }) {
  const no = (m) => ({ ok: false, message: `[set-godot-bin] ${m}` });
  const given = cleanPath(path);
  if (!given) return no(USAGE);
  if (/[\r\n"]/.test(given)) return no("the path must be one line without quotes in it.");
  const bin = resolve(root, given);
  if (!fs.existsSync(bin)) return no(`this program does not exist: ${bin}. Nothing was changed.`);
  if (fs.statSync(bin).isDirectory())
    return no(`${bin} is a folder: give the path of the Godot program in it. Nothing was changed.`);
  const v = versionFromBin(bin, { fsLike: fs, ...(execFn && { execFn }) });
  if (!v) return no(`${bin} is not a Godot program. Nothing was changed.`);
  try {
    writeLine(root, bin, fs);
  } catch (e) {
    return no(`${e.message}. Nothing was changed.`);
  }
  const differs = mismatchStatusLine(godotMismatch({ root, installed: v.majorMinor, fsLike: fs }));
  const version = v.full.replace(/\.stable$/, "");
  return {
    ok: true,
    message: `[set-godot-bin] GODOT_BIN is now ${bin} (Godot ${version}). No other line was changed. Restart Claude Code to use it.${differs ? `\n${differs}` : ""}`,
  };
}

if (isEntrypoint(import.meta.url)) {
  const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const args = process.argv.slice(2);
  const r = setGodotBin({ root, path: args.length === 1 ? args[0] : "" });
  (r.ok ? console.log : console.error)(r.message);
  process.exit(r.ok ? EXIT.pass : EXIT.fail);
}
