// Turns a finished web build into the copy that goes inside the app: adds the native shell
// (engines/web/release/mobile/shell.js) and takes out what only makes sense on a web site.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_ROOT } from "../paths.mjs";
import { listSite } from "./js-release-manifest.mjs";

const SOURCE = join(HARNESS_ROOT, ".playdreams/engines/web/release/mobile/shell.js");
export const SHELL = "playdreams-shell.js";
export const WORKER = "sw.js";

// Capacitor's Android project leaves these out of the app (ignoreAssetsPattern in its build.gradle).
const NOT_PACKED = /^(?:\..*|.*~|.*\.scc|cvs|thumbs\.db|picasa\.ini)$/i;
const notPacked = (path) => path.split("/").some((part) => NOT_PACKED.test(part));

export const MANIFEST_LINK = /[ \t]*<link\s[^>]*rel\s*=\s*["']?manifest\b[^>]*>[ \t]*\r?\n?/i;

// The shell has to run before any script of the game, so it is the first thing in <head>. A <head>
// inside a comment is not one.
function addShell(html) {
  const tag = `<script src="./${SHELL}"></script>`;
  for (const m of html.matchAll(/<!--[\s\S]*?-->|<head(?:\s[^>]*)?>/gi))
    if (!m[0].startsWith("<!--")) {
      const at = m.index + m[0].length;
      return `${html.slice(0, at)}\n    ${tag}${html.slice(at)}`;
    }
  // A page may leave its <head> out: the browser makes one from the first thing that belongs in it.
  const start = /^(?:\s|<!--[\s\S]*?-->|<!doctype[^>]*>|<html(?:\s[^>]*)?>)*/i.exec(html)[0].length;
  return `${html.slice(0, start)}${tag}\n${html.slice(start)}`;
}

/** Change `site` in place. → { notes }: what was left out and why. */
export function applyShell(site) {
  const page = join(site, "index.html");
  const html = readFileSync(page, "utf8").replace(MANIFEST_LINK, "");
  writeFileSync(page, addShell(html));
  writeFileSync(join(site, SHELL), readFileSync(SOURCE));

  const notes = [];
  const all = listSite(site).map((f) => f.path);
  const drop = (paths, why) => {
    for (const p of paths) rmSync(join(site, p));
    if (paths.length) notes.push(`left out of the app: ${paths.join(", ")} (${why})`);
  };
  drop(all.includes(WORKER) ? [WORKER] : [], "an app works offline without a service worker");
  drop(all.filter(notPacked), "Android does not pack files with such names");
  // The Android build unpacks every .gz file and drops the ending (seen with both Capacitor majors).
  const packed = all.filter((p) => /\.gz$/i.test(p) && !notPacked(p));
  const double = packed.filter((p) => all.includes(p.slice(0, -3)));
  drop(double, "the same files are there uncompressed, and Android would unpack these over them");
  for (const p of packed.filter((f) => !double.includes(f)))
    notes.push(
      `the game will not find ${p} in the app: Android unpacks .gz files and drops the ending. Use the file uncompressed (the app is compressed anyway) or with another ending`,
    );
  return { notes };
}
