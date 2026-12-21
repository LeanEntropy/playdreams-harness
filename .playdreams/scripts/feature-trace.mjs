#!/usr/bin/env node
// feature-trace — ADVISORY clause <-> check traceability for one feature contract (or all of them).
//
//   node .playdreams/scripts/feature-trace.mjs [<ID>…] [--root <dir>] [--json]
//
// Reports, per contract:
//   uncovered        active clauses no check links (checks[].clauses)
//   supersededLinks  checks linked to a superseded clause
//   unlinkedTests    GUT tests (`func test_…` in a .gd under the contract's OWN paths) that no gut
//                    check targets with at least one clause
//   clauseMismatches optional `# CLAUSE: <ID>/<C>` comments in GUT files (owned files plus every gut
//                    check's target file) cross-checked against the contract's checks[].clauses. A
//                    comment tags the next `func test_…` after it in the file.
// Traceability says a LINK exists; only the Stage 4 checks (feature-checks.mjs) say the behaviour
// holds. Information only: the validator copies the findings into its warnings and build-verify into
// the build record's `trace` field; nothing here blocks.
// EXIT: 0 always once a contract was read · 2 no contracts at all · 3 a named contract is absent.
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import {
  gameDirOf,
  globToRegExp,
  listContractIds,
  listFiles,
  readContract,
} from "./lib/feature-contract-store.mjs";
import { EXIT } from "./verdict.mjs";

export const TRACE_HEADER =
  "Traceability says a link exists; only Stage 4 checks (feature-checks.mjs) say the behaviour holds.";

const CLAUSE_RE = /^\s*#\s*CLAUSE:\s*([A-Za-z0-9][A-Za-z0-9_-]*)\/(\S+)\s*$/;
const FUNC_RE = /^\s*func\s+(test_\w+)\s*\(/;

/** Per test func in a GUT source: `{ func, tags: [{feature, clause}] }`; tags = comments above it. */
export function parseGutTests(src) {
  const out = [];
  let pending = [];
  for (const line of String(src).split(/\r?\n/)) {
    const c = CLAUSE_RE.exec(line);
    if (c) {
      pending.push({ feature: c[1], clause: c[2] });
      continue;
    }
    const f = FUNC_RE.exec(line);
    if (f) {
      out.push({ func: f[1], tags: pending });
      pending = [];
    }
  }
  return out;
}

/**
 * Pure trace of one contract. `ctx`: { files (gameDir-relative), read(rel) -> string|null }.
 * Returns { uncovered: [clauseId], supersededLinks: [{check, clause, supersededBy}],
 * unlinkedTests: ["file::func"], clauseMismatches: [string] }.
 */
export function traceContract(c, ctx) {
  const id = c?.feature;
  const clauses = Array.isArray(c?.clauses) ? c.clauses : [];
  const checks = Array.isArray(c?.checks) ? c.checks : [];
  const clauseById = new Map(clauses.map((k) => [k.id, k]));
  const linked = (ch) => (Array.isArray(ch.clauses) ? ch.clauses : []);

  const uncovered = clauses
    .filter((k) => k.status === "active" && !checks.some((ch) => linked(ch).includes(k.id)))
    .map((k) => k.id);

  const supersededLinks = [];
  for (const ch of checks)
    for (const cid of linked(ch)) {
      const k = clauseById.get(cid);
      if (k?.status === "superseded")
        supersededLinks.push({ check: ch.id, clause: cid, supersededBy: k.supersededBy ?? null });
    }

  // target "file::func" -> clauses linked by every gut check aiming at it
  const byTarget = new Map();
  for (const ch of checks) {
    if (ch.kind !== "gut" || typeof ch.target !== "string") continue;
    const t = ch.target.replaceAll("\\", "/");
    byTarget.set(t, [...(byTarget.get(t) ?? []), ...linked(ch)]);
  }
  const ownRes = (c?.paths?.own ?? []).map(globToRegExp);
  const owned = new Set(
    ctx.files.filter((f) => f.endsWith(".gd") && ownRes.some((re) => re.test(f))),
  );
  const targetFiles = [...byTarget.keys()].map((t) => t.split("::")[0]);
  const scan = [...new Set([...owned, ...targetFiles])].sort();

  const unlinkedTests = [];
  const clauseMismatches = [];
  for (const file of scan) {
    const src = ctx.read(file);
    if (src == null) continue;
    for (const { func, tags } of parseGutTests(src)) {
      const target = `${file}::${func}`;
      const links = byTarget.get(target) ?? [];
      if (owned.has(file) && links.length === 0) unlinkedTests.push(target);
      const mine = tags.filter((t) => t.feature === id).map((t) => t.clause);
      for (const cl of mine) {
        if (!clauseById.has(cl))
          clauseMismatches.push(`${target}: CLAUSE ${id}/${cl} names no clause in the contract`);
        else if (!links.includes(cl))
          clauseMismatches.push(
            `${target}: tagged CLAUSE ${id}/${cl}, but no check on this test links ${cl}`,
          );
      }
      if (mine.length)
        for (const cl of new Set(links))
          if (!mine.includes(cl))
            clauseMismatches.push(
              `${target}: a check links ${cl}, but the test's CLAUSE comments do not name it`,
            );
    }
  }
  return { uncovered, supersededLinks, unlinkedTests, clauseMismatches };
}

/** One line per finding, the form the validator's warnings and the CLI print. */
export function traceLines(t) {
  return [
    ...t.uncovered.map((k) => `clause ${k}: active, but no check covers it`),
    ...t.supersededLinks.map(
      (s) =>
        `check ${s.check}: linked to superseded clause ${s.clause}${s.supersededBy ? ` (superseded by ${s.supersededBy})` : ""}`,
    ),
    ...t.unlinkedTests.map((x) => `GUT test ${x}: in an owned path, linked to no clause`),
    ...t.clauseMismatches,
  ];
}

/** Trace every contract (or `ids`) under `root`. Returns { results: {ID: trace|{missing|error}} }. */
export function traceAll(root, ids = null, { files } = {}) {
  const { abs: gameAbs } = gameDirOf(root);
  const all = files ?? listFiles(gameAbs);
  const read = (rel) => {
    const p = join(gameAbs, rel);
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  };
  const results = {};
  for (const id of ids?.length ? ids : listContractIds(root)) {
    let c;
    try {
      c = readContract(root, id);
    } catch (e) {
      results[id] = { error: e.message };
      continue;
    }
    results[id] = c ? traceContract(c, { files: all, read }) : { missing: true };
  }
  return { results };
}

if (isEntrypoint(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--root");
  const root = at >= 0 ? args[at + 1] : process.cwd();
  const ids = args.filter((a, i) => !a.startsWith("--") && !(at >= 0 && i === at + 1));
  const { results } = traceAll(root, ids);
  const entries = Object.entries(results);
  if (args.includes("--json"))
    process.stdout.write(`${JSON.stringify({ note: TRACE_HEADER, results }, null, 2)}\n`);
  else {
    process.stdout.write(`[feature-trace] ADVISORY. ${TRACE_HEADER}\n`);
    if (!entries.length) process.stdout.write("no contracts under docs/features/\n");
    for (const [id, t] of entries) {
      if (t.missing) process.stdout.write(`${id}: no contract docs/features/${id}.contract.json\n`);
      else if (t.error) process.stdout.write(`${id}: ${t.error}\n`);
      else {
        const lines = traceLines(t);
        process.stdout.write(`${id}: ${lines.length ? `${lines.length} gap(s)` : "no gaps"}\n`);
        for (const l of lines) process.stdout.write(`  - ${l}\n`);
      }
    }
  }
  process.exitCode = !entries.length
    ? EXIT.unverifiable
    : entries.some(([, t]) => t.missing)
      ? EXIT.absent
      : EXIT.pass;
}
