#!/usr/bin/env node
// MEMORY-VS-TRANSCRIPT AUDIT (report-only): checks every live approved record in the persona logs
// (the records memory-replay injects into a dispatch) against this project's own transcripts,
// through the transcript-search index, and labels it supported / contradicted / no-evidence by the
// lexical rule documented in lib/memory-claim-audit.mjs.
//   node .playdreams/scripts/memory-transcript-audit.mjs [--agent civi|jen|dani|engineering]
//     [--json] [--all] [--root <dir>]      (--all also lists supported/unchecked records)
//
// It REPORTS only, like knowledge-staleness.mjs: it never rewrites, archives, supersedes or approves
// a record, and it is wired to no hook and no banner. The owner decides each flag. Build the
// transcript index first (see transcript-search.mjs); without one every verdict is unverifiable.
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { classifyRecord, keyTerms } from "./lib/memory-claim-audit.mjs";
import {
  normalizeNewlines,
  parseRecordMeta,
  splitRecords,
  stripMeta,
} from "./lib/memory-records.mjs";
import { AGENT_LOGS, BLOCK_OPEN, selectRecords } from "./memory-replay.mjs";
import { searchIndex } from "./transcript-query.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const HITS_PER_RECORD = 20;

/** The live approved records of one agent's log, exactly as replay selects them. */
export function liveRecords(root, agent, { now = new Date().toISOString() } = {}) {
  const rel = AGENT_LOGS[agent];
  const path = rel && join(root, rel);
  if (!path || !existsSync(path)) return [];
  const base = rel.split("/").pop().replace(/\.md$/, "");
  const { records } = splitRecords(normalizeNewlines(readFileSync(path, "utf8")));
  return selectRecords(
    records.map((r) => ({ ...r, ...parseRecordMeta(r, base), body: stripMeta(r.body) })),
    { now },
  ).map((r) => ({ ...r, agent, log: rel }));
}

/** Audit every live record of `agents`. `{ rows, error }`; error when the index is unusable. */
export async function auditMemory({
  root = process.cwd(),
  agents = Object.keys(AGENT_LOGS),
  now,
} = {}) {
  const rows = [];
  for (const agent of agents) {
    for (const rec of liveRecords(root, agent, { now })) {
      const terms = keyTerms(rec);
      let hits = [];
      if (terms.length) {
        const res = await searchIndex(terms.join(" "), {
          root,
          limit: HITS_PER_RECORD,
          withText: true,
        });
        if (res.error) return { rows, error: res.error };
        hits = res.hits;
      }
      const c = classifyRecord(rec, hits, { blockOpen: BLOCK_OPEN });
      rows.push({
        agent,
        log: rec.log,
        id: rec.id,
        heading: rec.heading.replace(/^#+\s*/, ""),
        ...c,
      });
    }
  }
  return { rows, error: null };
}

export function formatAudit(rows, { all = false } = {}) {
  const count = (v) => rows.filter((r) => r.verdict === v).length;
  const out = [
    `[memory-audit] ${rows.length} live record(s): ${count("contradicted")} contradicted, ` +
      `${count("supported")} supported, ${count("no-evidence")} no-evidence, ${count("unchecked")} unchecked`,
  ];
  for (const r of rows) {
    if (!all && (r.verdict === "supported" || r.verdict === "unchecked")) continue;
    out.push(`- [${r.verdict}] ${r.agent} ${r.id} — ${r.heading}`);
    out.push(`    terms: ${r.terms.join(", ")}`);
    for (const e of r.evidence) out.push(`    ${e.ts ?? "(no ts)"} ${e.source}: ${e.sentence}`);
  }
  out.push("Report only — nothing was changed. The owner decides each flag.");
  return out.join("\n");
}

async function main(argv) {
  const flag = (n) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
  const root = flag("root") ?? process.cwd();
  const agent = flag("agent");
  if (agent && !AGENT_LOGS[agent]) {
    console.error(`--agent must be one of: ${Object.keys(AGENT_LOGS).join(", ")}`);
    return verdict({
      status: "fail",
      checked: 0,
      of: 0,
      unit: "argument(s)",
      reason: "bad --agent",
    });
  }
  const { rows, error } = await auditMemory({ root, agents: agent ? [agent] : undefined });
  if (argv.includes("--json")) console.log(JSON.stringify({ error, rows }, null, 2));
  else
    console.log(
      error ? `[memory-audit] ${error}` : formatAudit(rows, { all: argv.includes("--all") }),
    );
  if (error) return unverifiable(error);
  if (!rows.length) return unverifiable("no live approved records in the persona logs");
  return verdict({
    status: "pass",
    checked: rows.length,
    of: rows.length,
    unit: "record(s) audited",
  });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  main(process.argv.slice(2)).then((v) => {
    process.exitCode = report("memory-transcript-audit", v);
  });
