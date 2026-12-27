// Source maps in a finished web build: they hold the game's source code, so nothing that is published
// may carry one. Shared by the web release and the playtest upload.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A source map as a comment that holds the map itself. Code that merely builds such a comment has a
// quote where the data would start, and is not a map. A quoted charset is part of a real one.
const INLINE_MAP =
  /\/[/*][#@]\s*sourceMappingURL=[dD][aA][tT][aA]:(?:=\\?["'][\w-]+\\?["']|[^,\s"'`])*,[^\s"'`]/;
// The last line of a file, when it is nothing but a link to a map file.
const LAST_LINK =
  /(^|\n)(?:\/\/[#@][ \t]*sourceMappingURL=[^\s"'`*]+\.map|\/\*[#@][ \t]*sourceMappingURL=[^\s"'`*]+\.map[ \t]*\*\/)\s*$/;

// A source map by its contents: version 3 with `mappings` as text, or with `sections` that carry an
// `offset`. A level can have a version, mappings or sections of its own, but not in that form.
function holdsMap(raw) {
  const text = raw.replace(/^\uFEFF/, "").replace(/^\)\]\}'[^\n]*\n/, "");
  try {
    const m = JSON.parse(text);
    if (Number(m?.version) !== 3) return false;
    const sections = Array.isArray(m.sections) ? m.sections : [];
    return typeof m.mappings === "string" || sections.some((s) => s?.offset);
  } catch {
    // Damaged JSON can still show the source.
    return /"version"\s*:\s*"?3\b/.test(text) && /"mappings"\s*:\s*"/.test(text);
  }
}

/** A map file. A game's own `.map` (a level) is told apart by its contents; unreadable counts as a map. */
export function isMapFile(file) {
  if (!/\.map$/i.test(file)) return false;
  if (/\.(?:[cm]?js|css)\.map$/i.test(file)) return true;
  try {
    return holdsMap(readFileSync(file, "utf8"));
  } catch {
    return true;
  }
}

/** A script, style sheet or page with a whole map inside it. */
export const hasInlineMap = (file) =>
  /\.(?:[cm]?js|css|html?)$/i.test(file) && INLINE_MAP.test(readFileSync(file, "utf8"));

/** The line that names a map file a copy or an upload leaves out. */
export const leftOutLine = (file) =>
  `${file.replaceAll("\\", "/")} left out: a source map, which shows your source code`;

/** Why a build with a map inside a file is not published, and what to do. */
export const inlineMapMessage = (file) =>
  `${file} contains a source map, which shows your source code to anyone who opens the game. ` +
  "Nothing was published. In the Vite config, set build.sourcemap to true or false, not " +
  '"inline". Then build and publish again. If a plugin or a library adds the map, turn it off there.';

/** Source maps under a folder, as their own files or inside another file. */
export const mapsIn = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => join(e.parentPath ?? e.path, e.name))
    .filter((f) => isMapFile(f) || hasInlineMap(f))
    .map((f) => f.slice(join(dir, "/").length).replaceAll("\\", "/"));

/** The bytes without a last line that links to a map. Read as latin1, so every other byte is kept. */
export const withoutMapLink = (bytes) =>
  Buffer.from(bytes.toString("latin1").replace(LAST_LINK, "$1"), "latin1");
