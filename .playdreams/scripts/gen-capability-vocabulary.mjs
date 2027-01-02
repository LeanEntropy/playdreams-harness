#!/usr/bin/env node
// Generate .playdreams/capability-vocabulary.txt — the word list the capability-report prose check
// caps unknown words against: one lower-case word per line, every word that occurs in at least 3
// shipped prose documents (agent-extensions, skills, personas, contexts, engines docs and the
// doctrine), with words inside code spans and fences excluded. Harness repo build step; spawns
// nothing. Regenerate whenever those docs change:
//   node .playdreams/scripts/gen-capability-vocabulary.mjs
//   node .playdreams/scripts/gen-capability-vocabulary.mjs --check   # exits 1 if stale
// Plan: the 2026-11-20 capability-reporting plan (maintainer repo) §5, §8.3, §11.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { report, verdict } from "./verdict.mjs";

export const VOCABULARY_PATH = ".playdreams/capability-vocabulary.txt";
const DOC_TREES = [
  ".playdreams/agent-extensions",
  ".playdreams/skills",
  ".playdreams/personas",
  ".playdreams/contexts",
  ".playdreams/engines",
];
const DOC_FILES = [".playdreams/harness-doctrine.md"];
const SKIP_DIRS = new Set(["node_modules", "__pycache__"]);
const MIN_DOCS = 3;

function walkMarkdown(fs, abs, out) {
  let entries;
  try {
    entries = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const child = nodePath.join(abs, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walkMarkdown(fs, child, out);
    } else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) out.push(child);
  }
  return out;
}

/** The prose of a markdown text: fenced blocks and inline code spans removed. */
export function proseOf(markdown) {
  const kept = [];
  let fence = null;
  for (const line of String(markdown).replace(/^﻿/, "").split(/\r?\n/)) {
    const m = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
      continue;
    }
    if (m) {
      fence = m[1];
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n").replace(/(`+)[\s\S]*?\1/g, " ");
}

/** Every word in 3 or more shipped prose docs, lower-cased and sorted. */
export function buildVocabulary(root, { fsLike = nodeFs } = {}) {
  const docs = DOC_TREES.flatMap((t) => walkMarkdown(fsLike, nodePath.join(root, t), []));
  for (const f of DOC_FILES)
    if (fsLike.existsSync(nodePath.join(root, f))) docs.push(nodePath.join(root, f));
  const counts = new Map();
  for (const doc of docs) {
    const words = new Set(
      proseOf(fsLike.readFileSync(doc, "utf8"))
        .toLowerCase()
        .match(/\p{L}+/gu),
    );
    for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return [...counts]
    .filter(([, n]) => n >= MIN_DOCS)
    .map(([w]) => w)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Write the vocabulary (exit 0), or with --check exit 1 when the file is missing or stale. */
export function runCli(argv, { root, fsLike = nodeFs, log = console.log } = {}) {
  const words = buildVocabulary(root, { fsLike });
  const text = words.length ? `${words.join("\n")}\n` : "";
  const path = nodePath.join(root, VOCABULARY_PATH);
  if (argv.includes("--check")) {
    let current = null;
    try {
      current = fsLike.readFileSync(path, "utf8").replace(/\r\n/g, "\n");
    } catch {
      /* missing → stale */
    }
    const fresh = current === text;
    log(fresh ? `${VOCABULARY_PATH} is current` : `${VOCABULARY_PATH} is stale — regenerate it`);
    return fresh ? 0 : 1;
  }
  fsLike.writeFileSync(path, text);
  log(`wrote ${VOCABULARY_PATH} (${words.length} words)`);
  return 0;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const root = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../..");
  const argv = process.argv.slice(2);
  const code = runCli(argv, { root, log: argv.includes("--check") ? () => {} : console.log });
  if (argv.includes("--check")) {
    const v = verdict({
      status: code === 0 ? "pass" : "fail",
      checked: 1,
      of: 1,
      unit: "vocabulary file",
      subject: VOCABULARY_PATH,
      ...(code === 0 ? {} : { reason: "stale or missing — regenerate it" }),
    });
    process.exit(report("gen-capability-vocabulary", v));
  }
}
