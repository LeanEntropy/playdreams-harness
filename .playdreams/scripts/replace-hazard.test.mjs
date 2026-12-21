// @policy-test
// `String.replace(pattern, <string>)` TREATS `$&`, `` $` ``, `$'` AND `$1` IN THE REPLACEMENT AS
// SUBSTITUTIONS. A rewriter that builds its replacement from file content splices the file's own
// surrounding text back into the output — a plausible-looking corruption with no error. The safe
// form is a function (`() => value`), taken literally. This scan finds every non-test call whose
// second argument is an identifier or a `${…}` template (the shapes that CAN carry content) and
// pins them to a reviewed allowlist: a new site is a failing test and a one-word reason here.
// Honest limits: a call split across lines escapes the regex, and the allowlist records what was
// REVIEWED, not what is safe — the reason is the review.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";

const REPO_ROOT = repoRoot(import.meta.url);
const SCAN_DIRS = [".playdreams/scripts", ".playdreams/hooks"];
const SKIP_DIRS = new Set(["node_modules", "dist"]);

// `.replace(<regex | string literal | identifier>, <identifier | template with ${}>)` on one line.
const FIRST_ARG = String.raw`(?:\/(?:\\.|[^\/\n])+\/[a-z]*|"(?:\\.|[^"\n])*"|'(?:\\.|[^'\n])*'|[A-Za-z_$][\w$.]*)`;
const SECOND_ARG = String.raw`(?:[A-Za-z_$][\w$.]*|` + "`[^`\\n]*\\$\\{[^`\\n]*`)";
const CALL_RE = new RegExp(
  String.raw`\.replace(?:All)?\(\s*${FIRST_ARG}\s*,\s*(${SECOND_ARG})\s*\)`,
  "g",
);

// file -> { arg: reason } — every reviewed site; a site is identified by its replacement argument.
export const REVIEWED_SITES = {
  ".playdreams/scripts/claude-md-blocks.mjs": {
    "`$1${eol}${table}${eol}$3`":
      "reviewed: the $1/$3 groups are the deliberate re-splice of the regex's own captures",
  },
  ".playdreams/scripts/export-ios-preset.mjs": {
    line: "reviewed: `line` is a preset line the exporter composed, never user or file content",
  },
  ".playdreams/scripts/knowledge-paths.mjs": {
    "nodePath.sep": "constant: a one-character path separator",
  },
  ".playdreams/scripts/resolve-sidecars-json.mjs": {
    eol: "constant: the target file's line ending",
  },
  ".playdreams/scripts/settings-hooks-merge.mjs": {
    eol: "constant: the target file's line ending",
  },
};

export function scanReplaceSites(root = REPO_ROOT) {
  const sites = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p);
        continue;
      }
      if (!e.name.endsWith(".mjs") || e.name.endsWith(".test.mjs")) continue;
      const rel = relative(root, p).replaceAll("\\", "/");
      const lines = readFileSync(p, "utf8").split(/\r?\n/);
      lines.forEach((line, i) => {
        for (const m of line.matchAll(CALL_RE)) sites.push({ file: rel, line: i + 1, arg: m[1] });
      });
    }
  };
  for (const d of SCAN_DIRS) walk(join(root, d));
  return sites;
}

test("replace-hazard: every replace-with-a-value site is on the reviewed allowlist, and vice versa", () => {
  const found = scanReplaceSites();
  const unreviewed = found.filter((s) => !REVIEWED_SITES[s.file]?.[s.arg]);
  assert.deepEqual(
    unreviewed.map((s) => `${s.file}:${s.line} .replace(…, ${s.arg})`),
    [],
    "a replacement built from a value can splice `$&`/`$1`/`` $` `` patterns from the content back in. " +
      "Pass a function (`() => value`) or, if the value is a constant/function/deliberate template, " +
      "add the site to REVIEWED_SITES with its one-word reason.",
  );
  const stale = [];
  for (const [file, args] of Object.entries(REVIEWED_SITES))
    for (const arg of Object.keys(args))
      if (!found.some((s) => s.file === file && s.arg === arg)) stale.push(`${file} (${arg})`);
  assert.deepEqual(
    stale,
    [],
    "reviewed sites that no longer exist — prune them, a list nobody prunes is a list nobody reads",
  );
});

test("replace-hazard: the scan recognises the hazardous shapes and ignores the safe ones", () => {
  const hits = (src) => [...src.matchAll(CALL_RE)].map((m) => m[1]);
  assert.deepEqual(hits("s.replace(/x/g, value)"), ["value"]);
  assert.deepEqual(hits('s.replaceAll("a", nodePath.sep)'), ["nodePath.sep"]);
  assert.deepEqual(hits("s.replace(RE, `pre${body}post`)"), ["`pre${body}post`"]);
  assert.deepEqual(hits('s.replace(/x/, "literal")'), []);
  assert.deepEqual(hits("s.replace(/x/, () => value)"), []);
  assert.deepEqual(hits("s.replace(/x/, `no interpolation`)"), []);
});
