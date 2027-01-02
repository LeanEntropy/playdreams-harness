// A textually clean 3-way merge is not a valid file: both sides adding the same `import` at
// different lines merges "cleanly" into a duplicate binding (a SyntaxError that once took the
// PlayDreams MCP server down). Before an auto-merge lands a JavaScript module or a JSON file, its
// merged text must parse. Zero-dependency: JSON.parse in process; `node --check` on a temp copy
// (execFileSync, no shell) for .mjs/.cjs/.js, so duplicate import bindings and every other early
// error are caught exactly as the runtime would report them. Only merged files are checked.
//
// Fail-closed only where the merge is to blame: when NEITHER input parses either (a JSONC file, a
// syntax newer than this node), the checker cannot judge the merge and stays silent.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { execFileSync } from "./env-child.mjs";
import { projectTmpRoot } from "./project-tmp.mjs";

const JS = new Set([".mjs", ".cjs", ".js"]);

export const isParseChecked = (rel) => {
  const ext = nodePath.extname(String(rel)).toLowerCase();
  return ext === ".json" || JS.has(ext);
};

// The module kinds a .js file may be read as: the nearest package.json's "type" decides; with none
// (or "commonjs"), node still detects ESM syntax, so either parse is accepted.
function jsKinds(rel, { root, fsLike }) {
  if (!root) return [".cjs", ".mjs"];
  let dir = nodePath.dirname(nodePath.join(root, rel));
  const top = nodePath.resolve(root);
  for (;;) {
    try {
      const pkg = JSON.parse(
        String(fsLike.readFileSync(nodePath.join(dir, "package.json"), "utf8")),
      );
      return pkg?.type === "module" ? [".mjs"] : [".cjs", ".mjs"];
    } catch {
      /* no (readable) package.json here — keep walking up */
    }
    if (nodePath.resolve(dir) === top) return [".cjs", ".mjs"];
    const up = nodePath.dirname(dir);
    if (up === dir) return [".cjs", ".mjs"];
    dir = up;
  }
}

// The SyntaxError line node prints, plus the line number from its `<file>:<line>` header.
function nodeMessage(stderr, file) {
  const s = String(stderr ?? "");
  const msg =
    s.split(/\r?\n/).find((l) => /^\w*Error\b/.test(l)) ??
    (s.trim().split(/\r?\n/)[0] || "syntax error");
  const esc = file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const at = s.match(new RegExp(`${esc}:(\\d+)`));
  return at ? `${msg.trim()} at line ${at[1]}` : msg.trim();
}

function checkJs(content, ext, tmpRoot) {
  const dir = nodeFs.mkdtempSync(nodePath.join(tmpRoot, "pd-parse-"));
  const file = nodePath.join(dir, `merged${ext}`);
  try {
    nodeFs.writeFileSync(file, content);
    execFileSync(process.execPath, ["--check", file], {
      stdio: ["ignore", "ignore", "pipe"],
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    });
    return null;
  } catch (e) {
    return nodeMessage(e.stderr, file);
  } finally {
    try {
      nodeFs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* temp cleanup is best-effort */
    }
  }
}

/** The parse error of `content` read as file `rel`, or null when it parses / is not checked. */
export function parseError({ rel, content, root = null, fsLike = nodeFs, tmpRoot } = {}) {
  const ext = nodePath.extname(String(rel)).toLowerCase();
  const text = String(content ?? "");
  if (ext === ".json") {
    try {
      JSON.parse(text.replace(/^﻿/, ""));
      return null;
    } catch (e) {
      return e.message;
    }
  }
  if (!JS.has(ext)) return null;
  const kinds = ext === ".js" ? jsKinds(rel, { root, fsLike }) : [ext];
  const tmp = tmpRoot ?? projectTmpRoot();
  let first = null;
  for (const k of kinds) {
    const err = checkJs(text, k, tmp);
    if (!err) return null;
    first ??= err;
  }
  return first;
}

/**
 * Why a merged result must not land: its parse error when it does not parse but at least one input
 * (ours / theirs) does — the merge itself broke it. null when it parses, is not a checked type, or
 * the inputs do not parse either (nothing to judge against).
 */
export function mergeParseError({
  rel,
  merged,
  ours,
  theirs,
  root = null,
  fsLike = nodeFs,
  tmpRoot,
} = {}) {
  if (!isParseChecked(rel) || typeof merged !== "string") return null;
  const o = { rel, root, fsLike, tmpRoot };
  const err = parseError({ ...o, content: merged });
  if (!err) return null;
  if (parseError({ ...o, content: theirs }) && parseError({ ...o, content: ours })) return null;
  return err;
}

export const refusedEvidence = (err) =>
  `merged result does not parse (${err}); kept yours, sidecar left for review`;
