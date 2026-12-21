#!/usr/bin/env node
// feature-contract-validate — structural truth of every feature contract (or the ones named).
//
//   node .playdreams/scripts/feature-contract-validate.mjs [<ID>…] [--root <dir>] [--json]
//
// ERRORS (exit 1): a rule missing quote/date/source/provenance; a clause naming a missing rule; an
// unresolved supersededBy / exceptionOf / clause check link; a supersede cycle; an exception whose
// target is not active; a paths glob matching no file under gameDir; a check target that does not
// resolve (GUT file + `func test_…` under gameDir; a scenario/timing spec at
// docs/features/<ID>/scenarios/<name>.json that passes the feature-scenario/1 schema, masks justified);
// a check with `regression.badRevision` but no `provenFailing` (feature-checks.mjs prove-fails); a
// REQUIRED check linked only to superseded clauses; a feature doc without `**Status:**` and
// `**Contract:** <ID>.contract.json`, or one saying "not started" while the contract owns files.
// WARNINGS: an active clause no check covers; a scenario spec warning; checks on a non-Godot engine
// (they report `unsupported` there); the feature-trace.mjs findings (checks on superseded clauses,
// unlinked GUT tests in owned paths, CLAUSE-comment mismatches — advisory, never errors).
// `approvalEvent: "unrecorded"` is legal.
// EXIT (verdict.mjs): 0 pass · 1 errors · 2 no contract found at all · 3 a named contract is absent.
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { traceContract, traceLines } from "./feature-trace.mjs";
import { resolveProjectEngine } from "./game-dir.mjs";
import {
  CHECK_KINDS,
  CLAUSE_STATUS,
  isIsoDate,
  PROVENANCE,
  SCHEMA,
} from "./lib/feature-contract-core.mjs";
import {
  FEATURES_DIR,
  gameDirOf,
  globToRegExp,
  listContractIds,
  listFiles,
  readContract,
} from "./lib/feature-contract-store.mjs";
import { scenarioNameOf, validateScenario } from "./lib/feature-scenario.mjs";
import { absent, nonEmpty, report, verdict } from "./verdict.mjs";

const blank = (v) => typeof v !== "string" || !v.trim();

/**
 * Validate one contract object. `ctx`: { gameAbs, files (gameDir-relative), docText (string|null),
 * exists(abs), read(abs) }. Returns { errors: [], warnings: [] }.
 */
export function validateContract(c, id, ctx) {
  const errors = [];
  const warnings = [];
  const E = (m) => errors.push(m);
  if (c?.schema !== SCHEMA) E(`schema is ${c?.schema}, expected ${SCHEMA}`);
  if (c?.feature !== id) E(`feature field ${c?.feature} does not match the file name ${id}`);
  const rules = Array.isArray(c?.rules) ? c.rules : [];
  const clauses = Array.isArray(c?.clauses) ? c.clauses : [];
  const checks = Array.isArray(c?.checks) ? c.checks : [];
  const dup = (arr, what) => {
    const seen = new Set();
    for (const x of arr) {
      if (seen.has(x.id)) E(`duplicate ${what} id ${x.id}`);
      seen.add(x.id);
    }
  };
  dup(rules, "rule");
  dup(clauses, "clause");
  dup(checks, "check");

  for (const r of rules) {
    if (blank(r.quote)) E(`rule ${r.id}: empty quote`);
    if (blank(r.source)) E(`rule ${r.id}: missing source`);
    if (blank(r.date)) E(`rule ${r.id}: missing date`);
    else if (!isIsoDate(r.date)) E(`rule ${r.id}: date ${r.date} is not ISO`);
    if (!PROVENANCE.includes(r.provenance))
      E(`rule ${r.id}: provenance must be ${PROVENANCE.join("|")}`);
  }

  const clauseById = new Map(clauses.map((k) => [k.id, k]));
  const checkById = new Map(checks.map((k) => [k.id, k]));
  for (const k of clauses) {
    if (!rules.some((r) => r.id === k.rule)) E(`clause ${k.id}: rule ${k.rule} does not exist`);
    if (!CLAUSE_STATUS.includes(k.status))
      E(`clause ${k.id}: status ${k.status} is not ${CLAUSE_STATUS.join("|")}`);
    if (k.status === "superseded" && !clauseById.has(k.supersededBy))
      E(`clause ${k.id}: supersededBy ${k.supersededBy} does not resolve`);
    if (k.status !== "superseded" && k.supersededBy)
      E(`clause ${k.id}: has supersededBy but status ${k.status}`);
    if (k.status === "exception") {
      const t = clauseById.get(k.exceptionOf);
      if (!t) E(`clause ${k.id}: exceptionOf ${k.exceptionOf} does not resolve`);
      else if (t.status !== "active")
        E(
          `clause ${k.id}: exception targets ${t.id}, which is ${t.status} (an exception narrows an ACTIVE clause)`,
        );
    }
    for (const ch of k.checks ?? [])
      if (!checkById.has(ch)) E(`clause ${k.id}: check ${ch} does not exist`);
  }
  // Supersede cycles: follow each chain; revisiting a node on the same walk is a cycle.
  for (const k of clauses) {
    const seen = new Set([k.id]);
    let cur = k;
    while (cur?.status === "superseded" && cur.supersededBy) {
      if (seen.has(cur.supersededBy)) {
        E(`clause ${k.id}: supersede cycle (${[...seen].join(" -> ")} -> ${cur.supersededBy})`);
        break;
      }
      seen.add(cur.supersededBy);
      cur = clauseById.get(cur.supersededBy);
    }
  }

  for (const g of [...(c?.paths?.own ?? []), ...(c?.paths?.shared ?? [])]) {
    const re = globToRegExp(g);
    if (!ctx.files.some((f) => re.test(f)))
      E(`paths glob "${g}" matches no file under the game dir`);
  }

  for (const ch of checks) {
    if (!CHECK_KINDS.includes(ch.kind))
      E(`check ${ch.id}: kind ${ch.kind} is not ${CHECK_KINDS.join("|")}`);
    const linked = (ch.clauses ?? []).map((x) => clauseById.get(x));
    (ch.clauses ?? []).forEach((x, i) => {
      if (!linked[i]) E(`check ${ch.id}: clause ${x} does not exist`);
    });
    if (ch.required && linked.length && linked.every((k) => k?.status === "superseded"))
      E(
        `check ${ch.id}: required, but every clause it covers is superseded (${ch.clauses.join(", ")})`,
      );
    const tErr = ch.kind === "gut" ? targetError(ch, ctx) : scenarioError(ch, id, ctx, warnings);
    if (tErr) E(`check ${ch.id}: ${tErr}`);
    if (ch.regression?.badRevision && !ch.regression.provenFailing?.rev)
      E(
        `check ${ch.id}: regression.badRevision ${ch.regression.badRevision} has no provenFailing — run feature-checks.mjs prove-fails --feature ${id} --check ${ch.id} --bad ${ch.regression.badRevision}`,
      );
  }
  if (ctx.engine && ctx.engine !== "godot" && checks.length)
    warnings.push(
      `engine ${ctx.engine}: feature checks are Godot-only and will report unsupported (unverifiable)`,
    );

  for (const k of clauses)
    if (k.status === "active" && !checks.some((ch) => (ch.clauses ?? []).includes(k.id)))
      warnings.push(`clause ${k.id}: active, but no check covers it`);

  const docRel = `${FEATURES_DIR}/${id}.md`;
  if (ctx.docText == null) E(`feature doc ${docRel} is missing`);
  else {
    const status = /\*\*Status:\*\*\s*([^\n]*)/.exec(ctx.docText);
    if (!status) E(`${docRel}: no **Status:** line`);
    if (!new RegExp(`\\*\\*Contract:\\*\\*\\s*\`?${id}\\.contract\\.json`).test(ctx.docText))
      E(`${docRel}: no **Contract:** ${id}.contract.json line`);
    if (status && /not\s+started/i.test(status[1]) && (c?.paths?.own ?? []).length)
      E(`${docRel}: Status says "not started" while the contract owns files`);
  }
  return { errors, warnings };
}

// A scenario/timing target: the project-root spec docs/features/<ID>/scenarios/<name>.json.
function scenarioError(ch, id, ctx, warnings) {
  if (!scenarioNameOf(id, ch.target))
    return `${ch.kind} target ${ch.target} must be docs/features/${id}/scenarios/<name>.json`;
  const abs = join(ctx.root, ch.target);
  if (!ctx.exists(abs)) return `scenario ${ch.target} does not exist`;
  let spec;
  try {
    spec = JSON.parse(ctx.read(abs));
  } catch (e) {
    return `scenario ${ch.target} is not valid JSON: ${e.message}`;
  }
  const v = validateScenario(spec, { kind: ch.kind });
  for (const w of v.warnings) warnings.push(`check ${ch.id}: ${w}`);
  return v.errors.length ? `scenario ${ch.target}: ${v.errors.join("; ")}` : null;
}

function targetError(ch, ctx) {
  const t = String(ch.target ?? "");
  if (!t) return "no target";
  const [file, fn] = t.split("::");
  const abs = join(ctx.gameAbs, file);
  if (!ctx.exists(abs)) return `target file ${file} does not exist under the game dir`;
  if (!fn || !/^test_\w+$/.test(fn)) return `gut target ${t} must name a func test_…`;
  const src = ctx.read(abs);
  if (!new RegExp(`^\\s*func\\s+${fn}\\s*\\(`, "m").test(src))
    return `func ${fn} not found in ${file}`;
  return null;
}

const readOr = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);

/** Validate every contract (or `ids`) under `root`. Returns { results: {ID: {errors,warnings}}, ok }. */
export function validateAll(root, ids = null) {
  const { abs: gameAbs } = gameDirOf(root);
  const files = listFiles(gameAbs);
  const engine = resolveProjectEngine(root);
  const results = {};
  for (const id of ids?.length ? ids : listContractIds(root)) {
    let c;
    try {
      c = readContract(root, id);
    } catch (e) {
      results[id] = { errors: [e.message], warnings: [] };
      continue;
    }
    if (!c) {
      results[id] = {
        errors: [`no contract ${FEATURES_DIR}/${id}.contract.json`],
        warnings: [],
        missing: true,
      };
      continue;
    }
    const docAbs = join(root, FEATURES_DIR, `${id}.md`);
    results[id] = validateContract(c, id, {
      root,
      engine,
      gameAbs,
      files,
      docText: existsSync(docAbs) ? readFileSync(docAbs, "utf8") : null,
      exists: existsSync,
      read: (p) => readFileSync(p, "utf8"),
    });
    // Advisory traceability; the uncovered-clause warning is already in validateContract's list.
    const t = traceContract(c, { files, read: (rel) => readOr(join(gameAbs, rel)) });
    results[id].warnings.push(...traceLines({ ...t, uncovered: [] }));
  }
  const ok = Object.values(results).every((r) => r.errors.length === 0);
  return { results, ok, verdict: contractsVerdict(results) };
}

/** The gate answer: no contract found is UNVERIFIABLE, a named contract missing is ABSENT. */
export function contractsVerdict(results) {
  const all = Object.values(results);
  const unit = "contract(s)";
  const empty = nonEmpty(all.length, unit, "no contracts under docs/features/ — nothing validated");
  if (empty) return empty;
  const missing = Object.entries(results)
    .filter(([, r]) => r.missing)
    .map(([id]) => id);
  if (missing.length) return absent(`named contract(s) not found: ${missing.join(", ")}`, { unit });
  const failed = all.filter((r) => r.errors.length).length;
  return verdict({
    status: failed ? "fail" : "pass",
    checked: all.length,
    of: all.length,
    unit,
    ...(failed ? { reason: `${failed} contract(s) with errors` } : {}),
  });
}

if (isEntrypoint(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--root");
  const root = at >= 0 ? args[at + 1] : process.cwd();
  const json = args.includes("--json");
  const ids = args.filter((a, i) => !a.startsWith("--") && !(at >= 0 && i === at + 1));
  const r = validateAll(root, ids);
  if (json) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  else {
    const entries = Object.entries(r.results);
    for (const [id, { errors, warnings }] of entries) {
      process.stdout.write(
        `${errors.length ? "[X]" : "[V]"} ${id}: ${errors.length} error(s), ${warnings.length} warning(s)\n`,
      );
      for (const e of errors) process.stdout.write(`  ERROR ${e}\n`);
      for (const w of warnings) process.stdout.write(`  WARN  ${w}\n`);
    }
  }
  process.exitCode = report("feature-contract-validate", r.verdict);
}
