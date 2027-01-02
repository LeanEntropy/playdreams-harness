#!/usr/bin/env node
// teardown-ledger — validate a reference-teardown CONFIDENCE LEDGER (JSONL) and the
// findings-to-decisions table that cites it; print the cross-track work orders.
//
//   node .playdreams/scripts/teardown-ledger.mjs --ledger <ledger.jsonl>
//        [--decisions <findings-to-decisions.md>] [--manifest <manifest.json>] [--work-orders] [--json]
//
// FAILS CLOSED unless the workflow is enabled (.playdreams/config.json referenceTeardown.enabled)
// and the teardown manifest (default: manifest.json beside the ledger) carries the USER's
// research-only confirmation (teardown-manifest.mjs confirm).
//
// THE RULES THIS MAKES STRUCTURAL (the teardown doctrine, guardrails G3-G5):
//   * One IDENTITY per ledger. Line 1 is {"type":"header","reference":{appId,developer,version}}.
//     Every source must name that appId (and, for shipped data, an allowed version). A finding
//     about a different app is the "web research found the wrong app" defect, made a failure.
//   * Every finding carries PROVENANCE. tag = observed | extracted | inferred | user-specified |
//     unknown — the reference lane's vocabulary (reference-vocabulary.mjs PROVENANCE_TAGS) with
//     its `unknown-unfilmed` generalised to `unknown` + a resolver. The tag must agree with its
//     sources: extracted needs a `data` source; observed needs a `video`/`device`/`owner` source
//     (video = clip + frame); user-specified needs an `owner` source; inferred needs a `basis`;
//     unknown needs a `resolver` naming the track that would close it, and may not carry a value.
//   * Research is identity-checked: a `research` source needs `url` + `identityEvidence`.
//   * A decision may not rest only on unknown findings or on an open conflict.
//
// --work-orders prints what each track owes the other: every unknown grouped by resolver kind,
// plus the single-source findings that would be upgraded by the OTHER track. That list is the
// hand-off between the data teardown and the video extraction — it is why the two run in parallel.
//
// Exit codes follow verdict.mjs: 0 pass, 1 fail, 2 unverifiable (no findings), 3 absent (a
// declared input file is missing).

import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import {
  ENABLE_HINT,
  MANIFEST_NAME,
  researchOnlyProblem,
  teardownEnabled,
} from "./teardown-config.mjs";
import {
  parseDecisions,
  summarize,
  TAGS,
  validateDecisions,
  workOrders,
} from "./teardown-decisions.mjs";
import { absent, report, unverifiable, verdict } from "./verdict.mjs";

export {
  parseDecisions,
  summarize,
  TAGS,
  validateDecisions,
  workOrders,
} from "./teardown-decisions.mjs";
export const SOURCE_KINDS = ["data", "video", "device", "owner", "research"];
export const OBSERVATIONAL = new Set(["video", "device", "owner"]);
export const RESOLVER_KINDS = ["data", "video", "device", "owner", "runtime", "legal"];
export const CROSS = ["corroborated", "single-source", "conflict"];
export const VOLATILITY = ["stable", "experiment", "remote-config", "recent"];

const nonEmpty = (s) => typeof s === "string" && s.trim().length > 0;

export function parseLedger(text) {
  const errors = [];
  const entries = [];
  let header = null;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("//")) return;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch (e) {
      errors.push(`line ${i + 1}: not JSON (${e.message})`);
      return;
    }
    if (obj.type === "header") {
      if (header) errors.push(`line ${i + 1}: second header — one ledger, one reference identity`);
      else header = obj;
    } else entries.push({ ...obj, _line: i + 1 });
  });
  return { header, entries, errors };
}

function checkHeader(header, errors) {
  const r = header?.reference;
  if (!r) {
    errors.push('no header line — line 1 must be {"type":"header","reference":{...}}');
    return null;
  }
  for (const k of ["appId", "developer", "version"])
    if (!nonEmpty(r[k])) errors.push(`header.reference.${k} is required`);
  const versions = new Set([r.version, ...(Array.isArray(r.versions) ? r.versions : [])]);
  return { appId: r.appId, versions };
}

function checkSource(s, where, id, errors) {
  if (!SOURCE_KINDS.includes(s?.kind)) {
    errors.push(`${where}: source.kind must be one of ${SOURCE_KINDS.join("|")}`);
    return;
  }
  if (s.kind !== "owner") {
    const [appId, version] = String(s.identity ?? "").split("@");
    if (!nonEmpty(appId))
      errors.push(`${where}: ${s.kind} source needs identity "<appId>@<version>"`);
    else if (appId !== id.appId)
      errors.push(
        `${where}: source identity ${appId} is not the ledger reference ${id.appId} (wrong app?)`,
      );
    else if (s.kind === "data" && !id.versions.has(version))
      errors.push(
        `${where}: data source version "${version ?? ""}" is not a declared reference version`,
      );
  }
  if (s.kind === "data" && !nonEmpty(s.ref))
    errors.push(`${where}: data source needs ref (file/table/object)`);
  if (s.kind === "video") {
    if (!nonEmpty(s.clip)) errors.push(`${where}: video source needs clip`);
    if (!Number.isInteger(s.frame)) errors.push(`${where}: video source needs an integer frame`);
  }
  if (s.kind === "device" && !(nonEmpty(s.ref) && nonEmpty(s.date)))
    errors.push(`${where}: device source needs ref and date`);
  if (s.kind === "owner" && !(nonEmpty(s.note) && nonEmpty(s.date)))
    errors.push(`${where}: owner source needs note and date`);
  if (s.kind === "research" && !(nonEmpty(s.url) && nonEmpty(s.identityEvidence)))
    errors.push(
      `${where}: research source needs url and identityEvidence (how the page was matched to this app)`,
    );
}

export function validateLedger({ header, entries }) {
  const errors = [];
  const id = checkHeader(header, errors);
  const seen = new Set();
  for (const e of entries) {
    const where = `line ${e._line} ${e.id ?? "(no id)"}`;
    if (!/^F-[A-Za-z0-9_.-]+$/.test(String(e.id ?? "")))
      errors.push(`${where}: id must match F-<slug>`);
    else if (seen.has(e.id)) errors.push(`${where}: duplicate id`);
    seen.add(e.id);
    if (!nonEmpty(e.claim)) errors.push(`${where}: claim is required`);
    if (!TAGS.includes(e.tag)) {
      errors.push(`${where}: tag must be one of ${TAGS.join("|")}`);
      continue;
    }
    const sources = Array.isArray(e.sources) ? e.sources : [];
    if (id)
      for (const [i, s] of sources.entries()) checkSource(s, `${where} sources[${i}]`, id, errors);
    const kinds = new Set(sources.map((s) => s?.kind));
    if (e.tag === "extracted" && !kinds.has("data"))
      errors.push(`${where}: extracted needs at least one data source`);
    if (e.tag === "observed" && ![...kinds].some((k) => OBSERVATIONAL.has(k)))
      errors.push(`${where}: observed needs a video, device or owner source`);
    if (e.tag === "user-specified" && !kinds.has("owner"))
      errors.push(`${where}: user-specified needs an owner source (their words are the evidence)`);
    if (e.tag === "inferred" && !nonEmpty(e.basis)) errors.push(`${where}: inferred needs basis`);
    if (e.tag !== "unknown" && sources.length === 0)
      errors.push(`${where}: ${e.tag} needs sources`);
    if (e.tag === "unknown") {
      if ("value" in e) errors.push(`${where}: unknown may not carry a value`);
      if (!RESOLVER_KINDS.includes(e.resolver?.kind) || !nonEmpty(e.resolver?.ask))
        errors.push(`${where}: unknown needs resolver {kind: ${RESOLVER_KINDS.join("|")}, ask}`);
    }
    if (e.crossCheck !== undefined && !CROSS.includes(e.crossCheck))
      errors.push(`${where}: crossCheck must be one of ${CROSS.join("|")}`);
    if (e.crossCheck === "corroborated") {
      const hasData = kinds.has("data");
      const hasObs = [...kinds].some((k) => OBSERVATIONAL.has(k));
      if (!(hasData && hasObs))
        errors.push(`${where}: corroborated needs a data source AND an observational source`);
    }
    if (e.crossCheck === "conflict" && !nonEmpty(e.conflictNote))
      errors.push(`${where}: conflict needs conflictNote`);
    if (e.volatility !== undefined && !VOLATILITY.includes(e.volatility))
      errors.push(`${where}: volatility must be one of ${VOLATILITY.join("|")}`);
  }
  return errors;
}

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** Workflow switch + research-only confirmation. Returns a failing verdict, or null to proceed. */
export function preconditions(
  ledgerPath,
  manifestPath,
  { cwd = process.cwd(), io = console } = {},
) {
  if (!teardownEnabled(cwd)) {
    io.error(ENABLE_HINT);
    return verdict({ status: "fail", reason: "reference-teardown is disabled for this project" });
  }
  const mPath = manifestPath ?? join(dirname(ledgerPath), MANIFEST_NAME);
  let m = null;
  try {
    m = JSON.parse(readFileSync(mPath, "utf8"));
  } catch {
    /* reported below as the missing confirmation */
  }
  const problem = researchOnlyProblem(m);
  return problem ? verdict({ status: "fail", reason: `${mPath}: ${problem}` }) : null;
}

export function main(argv = process.argv.slice(2), io = console, { cwd = process.cwd() } = {}) {
  const TOOL = "teardown-ledger";
  const ledgerPath = arg(argv, "--ledger");
  const decisionsPath = arg(argv, "--decisions");
  if (!ledgerPath) {
    io.error(
      "usage: teardown-ledger.mjs --ledger <ledger.jsonl> [--decisions <md>] [--manifest <m.json>] [--work-orders] [--json]",
    );
    return report(TOOL, absent("no --ledger given"), io);
  }
  if (!existsSync(ledgerPath)) return report(TOOL, absent(`ledger not found: ${ledgerPath}`), io);
  const blocked = preconditions(ledgerPath, arg(argv, "--manifest"), { cwd, io });
  if (blocked) return report(TOOL, blocked, io);
  if (decisionsPath && !existsSync(decisionsPath))
    return report(TOOL, absent(`decisions table not found: ${decisionsPath}`), io);
  const parsed = parseLedger(readFileSync(ledgerPath, "utf8"));
  if (parsed.entries.length === 0 && parsed.errors.length === 0)
    return report(
      TOOL,
      unverifiable("the ledger holds no findings", { of: 0, unit: "finding(s)" }),
      io,
    );
  const errors = [...parsed.errors, ...validateLedger(parsed)];
  let warnings = [];
  let rows = [];
  if (decisionsPath) {
    rows = parseDecisions(readFileSync(decisionsPath, "utf8"));
    if (rows.length === 0)
      errors.push(`${decisionsPath}: no table with a "Findings" column, or no rows`);
    const d = validateDecisions(rows, parsed.entries);
    errors.push(...d.errors);
    warnings = d.warnings;
  }
  const sum = summarize(parsed.entries);
  const orders = argv.includes("--work-orders") ? workOrders(parsed.entries) : undefined;
  if (argv.includes("--json"))
    io.log(
      JSON.stringify(
        { summary: sum, errors, warnings, decisions: rows.length, workOrders: orders },
        null,
        2,
      ),
    );
  else {
    for (const e of errors) io.error(`  [X] ${e}`);
    for (const w of warnings) io.error(`  [!] ${w}`);
    io.log(
      `  tags ${JSON.stringify(sum.byTag)} · corroborated ${sum.corroborated} · open conflicts ${sum.openConflicts}`,
    );
    if (orders)
      for (const [k, list] of Object.entries(orders)) {
        io.log(`  work orders -> ${k} (${list.length})`);
        for (const o of list) io.log(`    ${o.id}: ${o.ask}`);
      }
  }
  const n = parsed.entries.length;
  const v = errors.length
    ? verdict({
        status: "fail",
        checked: n,
        of: n,
        unit: "finding(s)",
        reason: `${errors.length} violation(s)`,
      })
    : verdict({
        status: "pass",
        checked: n,
        of: n,
        unit: "finding(s)",
        detail: decisionsPath ? `${rows.length} decision row(s) checked` : undefined,
      });
  return report(TOOL, v, io);
}

if (isEntrypoint(import.meta.url)) process.exit(main());
