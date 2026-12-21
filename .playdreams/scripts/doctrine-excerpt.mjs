#!/usr/bin/env node
// Keeps /orchestrator carrying Non-negotiable #7's first paragraph (the binding delegation test)
// verbatim from harness-doctrine.md, between the doctrine:delegation-test markers.
//   node .playdreams/scripts/doctrine-excerpt.mjs --check   exit 0 in sync, 1 drift, 2 unverifiable
//   node .playdreams/scripts/doctrine-excerpt.mjs --write   rewrite the block from the doctrine
// A missing doctrine, command file, #7 or marker is UNVERIFIABLE (exit 2), never a pass.
import "./lib/script-run.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "./paths.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

export const DOCTRINE = ".playdreams/harness-doctrine.md";
export const COMMAND = ".claude/commands/orchestrator.md";
const TOOL = "doctrine-excerpt";
const UNIT = "delegation-test block(s)";
const OPEN = "<!-- doctrine:delegation-test -->";
const CLOSE = "<!-- /doctrine:delegation-test -->";
const START = /^\s*7\. \*\*Orchestrator delegates real work/;

/** #7's first paragraph: from its opening line up to (not including) the first blank line. */
export function extractDelegationTest(doctrineText) {
  if (typeof doctrineText !== "string") return null;
  const lines = doctrineText.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => START.test(l));
  if (start < 0) return null;
  const out = [];
  for (let i = start; i < lines.length && lines[i].trim() !== ""; i++) out.push(lines[i].trim());
  return out.join("\n");
}

/** Replace the text between the markers with `excerpt` → { text, changed }. Throws on a missing marker. */
export function syncBlock(commandText, excerpt) {
  const a = commandText.indexOf(OPEN);
  const b = commandText.indexOf(CLOSE);
  if (a < 0 || b < 0 || b < a)
    throw new Error(`doctrine-excerpt: marker missing (${a < 0 ? OPEN : CLOSE}) in ${COMMAND}`);
  const eol = commandText.includes("\r\n") ? "\r\n" : "\n";
  const body = excerpt.replace(/\r?\n/g, () => eol);
  const text = `${commandText.slice(0, a + OPEN.length)}${eol}${body}${eol}${commandText.slice(b)}`;
  return { text, changed: text !== commandText };
}

/** The --check / --write verdict for the pair under `root`. `write` rewrites a drifted block. */
export function evaluate(root, { write = false } = {}) {
  const docPath = join(root, DOCTRINE);
  const cmdPath = join(root, COMMAND);
  for (const p of [docPath, cmdPath])
    if (!existsSync(p))
      return unverifiable(`missing input ${p} — nothing to compare`, { unit: UNIT });
  const excerpt = extractDelegationTest(readFileSync(docPath, "utf8"));
  if (!excerpt)
    return unverifiable(`Non-negotiable #7 not found in ${DOCTRINE} — nothing to compare`, {
      unit: UNIT,
    });
  let res;
  try {
    res = syncBlock(readFileSync(cmdPath, "utf8"), excerpt);
  } catch (e) {
    return unverifiable(e.message, { unit: UNIT });
  }
  const ok = (detail) => verdict({ status: "pass", checked: 1, of: 1, unit: UNIT, detail });
  if (write) {
    if (res.changed) writeFileSync(cmdPath, res.text);
    return ok(`${res.changed ? "wrote" : "already in sync"} ${COMMAND}`);
  }
  if (res.changed)
    return verdict({
      status: "fail",
      checked: 0,
      of: 1,
      unit: UNIT,
      reason: `${COMMAND} drifted from ${DOCTRINE} #7 — fix: node .playdreams/scripts/doctrine-excerpt.mjs --write`,
    });
  return ok(`${COMMAND} in sync with ${DOCTRINE}`);
}

export function main(argv, root = repoRoot(import.meta.url), io = console) {
  const mode = argv[0];
  if (mode !== "--check" && mode !== "--write")
    return report(
      TOOL,
      unverifiable("usage: doctrine-excerpt.mjs --check | --write", { unit: UNIT }),
      io,
    );
  return report(TOOL, evaluate(root, { write: mode === "--write" }), io);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  process.exit(main(process.argv.slice(2)));
