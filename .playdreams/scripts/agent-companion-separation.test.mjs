// @policy-test
// AGENT INFRA AND THE COMPANION TOOL ARE SEPARATE (owner directive, 2026-11-23). The agent code and
// infrastructure — the role registry, the composer, revisions, signals and the feedback ledger, the
// behavioural evals and the improver — never imports a Companion module, and no Companion module
// imports agent infra. A Companion signal for the improver, if ever wanted, is a deliberate design
// decision, not a bridge one module quietly adds. Direct imports (static, re-export, dynamic) with a
// relative specifier are checked; both sets are named explicitly below. ALLOW holds only imports that
// predate the directive, each with its reason; it only shrinks.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// The Companion tool: its modules and the writers of .playdreams/var/companion.
export const COMPANION = [
  /^\.playdreams\/scripts\/companion[^/]*\.mjs$/,
  /^\.playdreams\/scripts\/lib\/companion[^/]*\.mjs$/,
  /^\.playdreams\/scripts\/lesson-companion[^/]*\.mjs$/,
  /^\.playdreams\/scripts\/decision-companion[^/]*\.mjs$/, // replies/decisions/agent events writer
  /^\.playdreams\/scripts\/render-companion-site[^/]*\.mjs$/, // renders .playdreams/var/companion
];

// Agent code and infrastructure.
export const AGENT_INFRA = [
  /^\.playdreams\/scripts\/lib\/roles[^/]*\.mjs$/,
  /^\.playdreams\/scripts\/persona-[^/]*\.mjs$/,
  /^\.playdreams\/scripts\/lib\/persona-[^/]*\.mjs$/,
  /^\.playdreams\/scripts\/projection-compose[^/]*\.mjs$/,
  /^\.playdreams\/scripts\/lib\/agent-feedback[^/]*\.mjs$/, // the feedback ledger (Phase 6)
  /^\.playdreams\/scripts\/scope-state-rejections[^/]*\.mjs$/, // gate signals (Phase 6)
  /^harness-dev\/eval\/.+\.mjs$/, // behavioural evals
  /^harness-dev\/improver\/.+\.mjs$/, // the improver
  /^harness-dev\/scripts\/(?:lib\/)?improver?-[^/]*\.mjs$/, // improve-*, improver-* (Phase 8)
  /^harness-dev\/scripts\/agent-metrics[^/]*\.mjs$/,
  /^harness-dev\/scripts\/persona-pins[^/]*\.mjs$/, // regression pins (Phase 8)
  /^harness-dev\/scripts\/lib\/measurement-add[^/]*\.mjs$/, // improver measurement entries (Phase 8)
];

// "<importer> -> <imported>": reason. Pre-existing imports only. EMPTY since the Companion page
// prefixes moved into Companion's own lib/companion-partitions.mjs; it stays empty (a test pins it).
export const ALLOW = Object.freeze({});

const SCAN = [".playdreams/scripts", ".playdreams/hooks", "harness-dev"];
const SKIP = new Set(["node_modules", "dist", ".git", "worktrees"]);
const IMPORT_RE =
  /(?:^|[\s;])(?:import|export)\s[^'"`;]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|^\s*import\s*["']([^"']+)["']/gm;

function walk(rel, out) {
  const abs = join(REPO, rel);
  if (!existsSync(abs)) return out;
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const r = posix.join(rel, e.name);
    if (e.isDirectory()) walk(r, out);
    else if (e.name.endsWith(".mjs")) out.push(r);
  }
  return out;
}

const inSet = (set, rel) => set.some((re) => re.test(rel));

/** The repo-relative modules `rel` imports by a relative specifier. */
export function importsOf(rel, src) {
  const out = new Set();
  for (const m of src.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2] ?? m[3];
    if (!spec?.startsWith(".")) continue;
    out.add(relative(REPO, resolve(REPO, dirname(rel), spec)).replace(/\\/g, "/"));
  }
  return [...out];
}

/** Every crossing between the two sets, as "<importer> -> <imported>". */
export function crossings(files, read) {
  const hits = [];
  for (const rel of files) {
    const a = inSet(AGENT_INFRA, rel);
    const c = inSet(COMPANION, rel);
    if (!a && !c) continue;
    for (const dep of importsOf(rel, read(rel)))
      if ((a && inSet(COMPANION, dep)) || (c && inSet(AGENT_INFRA, dep)))
        hits.push(`${rel} -> ${dep}`);
  }
  return hits.sort();
}

test("the import scanner sees static, re-export and dynamic imports, relative only", () => {
  const src = [
    'import { a } from "./companion-page.mjs";',
    'export { b } from "../scripts/lib/roles.mjs";',
    'const m = await import("./lib/persona-rev.mjs");',
    'import nodeFs from "node:fs";',
  ].join("\n");
  assert.deepEqual(importsOf(".playdreams/scripts/x.mjs", src).sort(), [
    ".playdreams/scripts/companion-page.mjs",
    ".playdreams/scripts/lib/persona-rev.mjs",
    ".playdreams/scripts/lib/roles.mjs",
  ]);
  const files = [
    ".playdreams/scripts/lib/persona-rev.mjs",
    ".playdreams/scripts/companion-page.mjs",
  ];
  const read = (f) =>
    f.includes("persona-rev") ? 'import "../companion-page.mjs";' : 'import "./lib/roles.mjs";';
  assert.deepEqual(crossings(files, read), [
    ".playdreams/scripts/companion-page.mjs -> .playdreams/scripts/lib/roles.mjs",
    ".playdreams/scripts/lib/persona-rev.mjs -> .playdreams/scripts/companion-page.mjs",
  ]);
});

test("the allowlist is empty and stays empty: a re-added crossing fails", () => {
  assert.deepEqual(Object.keys(ALLOW), [], "no Companion <-> agent-infra import is allowed");
});

test("no agent-infra module imports a Companion module, and no Companion module imports agent infra", () => {
  const files = SCAN.flatMap((d) => walk(d, []));
  const hits = crossings(files, (rel) => readFileSync(join(REPO, rel), "utf8"));
  const unexpected = hits.filter((h) => !Object.hasOwn(ALLOW, h));
  assert.deepEqual(
    unexpected,
    [],
    `agent infra and the Companion tool must stay separate:\n${unexpected.join("\n")}`,
  );
  const stale = Object.keys(ALLOW).filter((k) => !hits.includes(k));
  assert.deepEqual(
    stale,
    [],
    "an ALLOW entry no longer matches an import — remove it (the list only shrinks)",
  );
});
