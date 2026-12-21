#!/usr/bin/env node
// Generate .playdreams/agent-extensions/scripts-index.md — an on-demand index of every
// agent-invocable CLI script under .playdreams/scripts/ (name, one-line purpose, key flags),
// harvested MECHANICALLY from each script's header comment (doctrine Non-negotiable #8:
// a derivable artifact is generated, never hand-maintained). The index is COMMITTED (it ships
// to projects via template-manifest.json; installed projects never regenerate it) and kept in
// sync structurally by scripts-index.test.mjs. It is pointed to once from the doctrine's
// "References (read on demand)" section — never inlined into always-on context.
//   node .playdreams/scripts/scripts-index-build.mjs           # regenerate
//   node .playdreams/scripts/scripts-index-build.mjs --check   # exit 1 if stale
import "./lib/script-run.mjs";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "./paths.mjs";

const SCRIPTS_REL = ".playdreams/scripts";
export const INDEX_REL = ".playdreams/agent-extensions/scripts-index.md";
const SKIP_DIRS = new Set(["node_modules", "dist", "__fixtures__"]);
const MIN_PURPOSE_CHARS = 12; // shorter than this is a label, not a purpose

function walk(absDir, rel, out = []) {
  for (const e of readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(nodePath.join(absDir, e.name), `${rel}/${e.name}`, out);
      continue;
    }
    if (e.name.endsWith(".mjs") && !e.name.endsWith(".test.mjs")) out.push(`${rel}/${e.name}`);
  }
  return out;
}

const HEADER_WINDOW = 30; // header comments live in the first lines, sometimes below the imports

// Comment blocks (contiguous `//` runs or one `/* */` block) within the header window.
// Many scripts put imports first and the header comment right after — both shapes count.
// The script-run telemetry stamp (`import "./lib/script-run.mjs";`) is not header content:
// its one line never counts toward the window, so adding it cannot push a header out of view.
export const STAMP_RE = /^import "(?:\.\.?\/)+(?:lib\/)?script-run\.mjs";$/;

export function headerBlocks(src) {
  const lines = String(src)
    .split(/\r?\n/)
    .filter((l) => !STAMP_RE.test(l.trim()))
    .slice(0, HEADER_WINDOW);
  const blocks = [];
  let cur = null;
  let inBlock = false;
  for (const raw of lines) {
    const t = raw.trim();
    if (inBlock || t.startsWith("/*")) {
      if (!inBlock) cur = [];
      inBlock = !t.includes("*/");
      cur.push(
        t
          .replace(/^\/?\*+\/?/, "")
          .replace(/\*+\/$/, "")
          .trim(),
      );
      if (!inBlock) {
        blocks.push(cur);
        cur = null;
      }
      continue;
    }
    if (t.startsWith("//")) {
      if (!cur) cur = [];
      cur.push(t.replace(/^\/\/\s?/, "").trim());
      continue;
    }
    if (cur) {
      blocks.push(cur);
      cur = null;
    }
  }
  if (cur) blocks.push(cur);
  return blocks;
}

const isSelfPath = (line, name) =>
  line === name || line.endsWith(`/${name}`) || line === name.replace(/\.mjs$/, "");

// One-line purpose = the first up-to-two non-empty lines of the first comment block that is
// not just the script's own path. null when missing or too short to route on.
export function extractPurpose(src, name = "") {
  for (const block of headerBlocks(src)) {
    const lines = block.filter((l) => l !== "" && !l.startsWith("#!") && !isSelfPath(l, name));
    if (!lines.length) continue;
    let purpose = lines[0];
    if (!/[.:]$/.test(purpose) && lines[1]) purpose = `${purpose} ${lines[1]}`;
    if (purpose.length > 180) purpose = `${purpose.slice(0, 179).trimEnd()}…`;
    return purpose.length >= MIN_PURPOSE_CHARS ? purpose : null;
  }
  return null;
}

// Key flags = `--flag` tokens named anywhere in the header-window comments (mechanical, deduped).
export function extractFlags(src, cap = 8) {
  const text = headerBlocks(src).flat().join(" ");
  const seen = new Set();
  for (const m of text.matchAll(/(?<![\w-])--[a-z][a-z0-9-]*/gi)) seen.add(m[0]);
  return [...seen].slice(0, cap);
}

const isCli = (src) => src.includes("process.argv");

// A shim whose entry guard dynamic-imports its CLI driver (`import("./x-cli.mjs")`, split out for the
// line cap): its flags live in the driver, so the shim row harvests the driver header too.
export function shimDriver(src) {
  return String(src).match(/import\("\.\/([\w-]+-cli\.mjs)"\)/)?.[1] ?? null;
}

function shimFlags(root, rel, src) {
  const own = extractFlags(src);
  const driver = shimDriver(src);
  if (!driver) return own;
  let drv;
  try {
    drv = readFileSync(nodePath.join(root, nodePath.dirname(rel), driver), "utf8");
  } catch {
    return own;
  }
  return [...new Set([...own, ...extractFlags(drv)])].slice(0, 8);
}

// name-prefix cluster (economy-*, jen-*, web-*, ...); singleton prefixes collapse into "misc".
export function groupOf(name, prefixCounts) {
  const prefix = name.split("-")[0];
  return (prefixCounts.get(prefix) ?? 0) >= 2 ? prefix : "misc";
}

export function collectEntries(root) {
  const entries = [];
  const undocumented = [];
  for (const rel of walk(nodePath.join(root, SCRIPTS_REL), SCRIPTS_REL)) {
    const src = readFileSync(nodePath.join(root, rel), "utf8");
    if (!isCli(src)) continue; // library module — never Bash-invoked, noise in an index
    const name = rel.slice(SCRIPTS_REL.length + 1);
    const purpose = extractPurpose(src, name.split("/").pop());
    if (purpose === null) {
      undocumented.push(name);
      continue;
    }
    entries.push({ name, purpose, flags: shimFlags(root, rel, src) });
  }
  return { entries, undocumented };
}

const cell = (s) => s.replaceAll("|", "\\|");

export function renderIndex({ entries, undocumented }) {
  const prefixCounts = new Map();
  for (const e of entries) {
    const p = e.name.split("-")[0];
    prefixCounts.set(p, (prefixCounts.get(p) ?? 0) + 1);
  }
  const groups = new Map();
  for (const e of entries) {
    const g = groupOf(e.name, prefixCounts);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(e);
  }
  const names = [...groups.keys()].filter((g) => g !== "misc").sort();
  if (groups.has("misc")) names.push("misc");

  const out = [
    "# Scripts index — agent-invocable CLIs in `.playdreams/scripts/`",
    "",
    "<!-- GENERATED by scripts-index-build.mjs from script header comments — do NOT hand-edit.",
    "     Regenerate: node .playdreams/scripts/scripts-index-build.mjs -->",
    "",
    "Read on demand only — never load this file into always-on context. Run any script as",
    "`node .playdreams/scripts/<name>`; the script's own header comment (and `--help` where",
    "present) is the detail layer once located here. Purposes and flags are harvested",
    "mechanically from each script's leading header comment.",
    "",
    "Writing a new one? Any CLI that can exit non-zero is a gate, and a gate reports through",
    "`verdict.mjs` — adopt it in the first commit (`agent-extensions/_verdict-contract.md`).",
    "",
  ];
  for (const g of names) {
    out.push(`## ${g}`, "", "| Script | Purpose | Key flags |", "|---|---|---|");
    for (const e of groups.get(g)) {
      const flags = e.flags.map((f) => `\`${f}\``).join(" ") || "—";
      out.push(`| \`${e.name}\` | ${cell(e.purpose)} | ${flags} |`);
    }
    out.push("");
  }
  if (undocumented.length) {
    out.push(
      "## Missing or unusable header comments — fix at source, then regenerate",
      "",
      "These are CLI scripts whose leading header comment is absent or too short to index.",
      "They are listed (not silently skipped) so the header gets written:",
      "",
    );
    for (const n of undocumented) out.push(`- \`${n}\``);
    out.push("");
  }
  return out.join("\n");
}

export function buildIndex(root) {
  return renderIndex(collectEntries(root));
}

// The machine-readable twin: every entrypoint the index lists (documented or not), paths relative
// to .playdreams/scripts. Tests read it (script-run-inventory.test.mjs) instead of re-deriving it.
export const LIST_REL = ".playdreams/agent-extensions/scripts-index.json";
export function buildList(root) {
  const { entries, undocumented } = collectEntries(root);
  const entrypoints = [...entries.map((e) => e.name), ...undocumented].sort();
  return `${JSON.stringify({ generatedBy: "scripts-index-build.mjs", entrypoints }, null, 2)}\n`;
}

function main(argv) {
  const root = repoRoot(import.meta.url);
  const outPath = nodePath.join(root, INDEX_REL);
  const next = buildIndex(root);
  const listPath = nodePath.join(root, LIST_REL);
  const nextList = buildList(root);
  if (argv.includes("--check")) {
    for (const [rel, abs, want] of [
      [INDEX_REL, outPath, next],
      [LIST_REL, listPath, nextList],
    ]) {
      let cur = "";
      try {
        cur = readFileSync(abs, "utf8");
      } catch {
        console.error(
          `[scripts-index] ${rel} missing — run: node ${SCRIPTS_REL}/scripts-index-build.mjs`,
        );
        return 1;
      }
      if (cur.replaceAll("\r\n", "\n") !== want) {
        console.error(
          `[scripts-index] STALE ${rel} — a script changed without a regen. ` +
            `Fix: node ${SCRIPTS_REL}/scripts-index-build.mjs`,
        );
        return 1;
      }
    }
    console.log("[scripts-index] in sync");
    return 0;
  }
  writeFileSync(outPath, next);
  writeFileSync(listPath, nextList);
  const { entries, undocumented } = collectEntries(root);
  console.log(`[scripts-index] wrote ${INDEX_REL}: ${entries.length} scripts indexed`);
  if (undocumented.length)
    console.log(
      `[scripts-index] ${undocumented.length} CLI script(s) lack a usable header comment — ` +
        "listed in the index for fixing",
    );
  return 0;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  process.exit(main(process.argv.slice(2)));
}
