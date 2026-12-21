#!/usr/bin/env node
// readiness-claims — the language lint. No COMMITTED ARTIFACT may claim the build resembles the
// reference unless the reference comparison passed and its evidence bundle is on disk.
//
//   node .playdreams/scripts/readiness-claims.mjs [--root <dir>] [--json <out>]
//   node .playdreams/scripts/readiness-claims.mjs --final         # a build may not be done without a PASSED comparison
//   node .playdreams/scripts/readiness-claims.mjs --render        # print the three gate lines
//
// WHAT IT IS FOR. "17/17 wired, exit 0" was relayed as evidence the art matched the footage.
// `art-wired.mjs` never claimed that and could not; the claim was added on the way out. So the
// non-claim now lives IN THE GATE'S OWN OUTPUT STRING, and this lint refuses any readiness
// artifact that carries a resemblance claim without `referenceComparison: PASS` and the evidence
// directory behind it. `NOT RUN` is the default and is NEVER counted as a pass (plan §5.3).
//
// ITS HONEST LIMIT, stated where it cannot be lost: A LINT GOVERNS ARTIFACTS, NOT CONVERSATION.
// A person can still type "it matches the reference" into a message, and nothing here stops them.
// What this guarantees is narrower and worth having: no committed artifact carries the claim
// without the evidence bundle behind it.
//
// WHY `matches` IS CONTEXT-SCOPED AND THE REST ARE NOT. This game's own HUD reads "Matches 10",
// its telemetry counts matches, and its rules module is about matching tiles. A lint that fires on
// a score label is a lint someone switches off within a week, and a switched-off lint protects
// nothing. So `matches` fires only within CLAIM_WINDOW characters of a word naming the reference;
// `resembles`, `reference-faithful`, `faithful to the reference` and `looks like the reference`
// have no innocent reading in this repo and fire on sight.
import "./lib/script-run.mjs";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { repoRoot } from "./paths.mjs";

export const SCHEMA_VERSION = 1;
export const HARNESS_ROOT = repoRoot(import.meta.url);

// THE LITERAL NON-CLAIM SUFFIXES (plan §5.3). A `node --test` asserts these are present and
// unaltered; changing one is a deliberate act, not a wording tidy-up.
export const NON_CLAIMS = {
  artWired: "wiring only; resemblance not evaluated",
  artDecency: "known broken-art detectors only",
};
export const GATE_ORDER = ["artWired", "artDecency", "referenceComparison"];
export const LABEL_WIDTH = 21; // "referenceComparison:" + one space
export const NOT_RUN = "NOT RUN";
export const CLAIM_WINDOW = 60;

const REFERENCE_WORDS = "reference|footage|original|source clip";
export const CLAIM_PATTERNS = [
  { id: "resembles", re: /\bresembles?\b/i },
  { id: "reference-faithful", re: /\breference[- ]faithful\b/i },
  { id: "faithful to the reference", re: /\bfaithful to the (reference|footage)\b/i },
  { id: "looks like the reference", re: /\blooks like the (reference|footage)\b/i },
  {
    id: "matches",
    re: new RegExp(
      `\\bmatch(es|ed|ing)?\\b[^\\n]{0,${CLAIM_WINDOW}}\\b(${REFERENCE_WORDS})\\b` +
        `|\\b(${REFERENCE_WORDS})\\b[^\\n]{0,${CLAIM_WINDOW}}\\bmatch(es|ed|ing)?\\b`,
      "i",
    ),
  },
];

/** The three gate lines, verbatim. `referenceComparison` defaults to NOT RUN. */
export function readinessLines(state = {}) {
  return GATE_ORDER.map((gate) => {
    const status = state[gate] ?? NOT_RUN;
    const suffix = NON_CLAIMS[gate] ? ` — ${NON_CLAIMS[gate]}` : "";
    return `${`${gate}:`.padEnd(LABEL_WIDTH)}${status}${suffix}`;
  });
}

/** NOT RUN IS NEVER A PASS. Readiness needs referenceComparison to have actually passed. */
export const readinessOk = (state = {}) => state.referenceComparison === "PASS";

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/**
 * The reference comparison's own record, and whether the bundle it names is really there.
 *
 * THE ROUTE RESULT IS THE AUTHORITY, NOT THIS FILE. `results/reference-comparison.json` is
 * whatever the last comparison left behind, and on its own it cannot say WHICH run produced
 * it — so a stale PASS from a previous build reads exactly like a current one, and the
 * status-plus-directory-exists test cannot tell them apart. When the caller supplies the
 * current route result, the comparison is taken FROM that run (bound to its build
 * fingerprint) and this file is used only to locate the evidence bundle.
 */
export function readReferenceComparison(root, routeResult = null) {
  const path = join(root, "results", "reference-comparison.json");
  const fromRoute = routeResult
    ? {
        ran: (routeResult.checks ?? []).find((c) => c.id === "referenceComparison") ?? null,
        unverified: (routeResult.unverified ?? []).find((u) => u.id === "referenceComparison") ?? null,
        fingerprint: routeResult.fingerprint?.fingerprint ?? null,
      }
    : null;

  // A CURRENT-RUN UNVERIFIED RECORD. On an unvalidated dimension the comparison is not run
  // because it cannot judge the build — that is a real outcome of THIS run, and it must not
  // be satisfiable by a leftover PASS from a 2D run of something else.
  if (fromRoute?.unverified)
    return {
      status: "UNVERIFIED",
      fromRoute: true,
      reason: fromRoute.unverified.reason,
      needs: fromRoute.unverified.needs,
      fingerprint: fromRoute.fingerprint,
      evidencePresent: false,
      path,
      invariants: [],
    };

  if (!existsSync(path)) return { status: NOT_RUN, reason: `no ${relative(root, path)}`, evidencePresent: false, fromRoute: Boolean(fromRoute) };
  const j = readJson(path);
  const rc = j?.referenceComparison;
  if (!rc?.status) return { status: NOT_RUN, reason: `${relative(root, path)} carries no referenceComparison.status`, evidencePresent: false, fromRoute: Boolean(fromRoute) };
  const dir = rc.evidenceDir ? resolve(root, rc.evidenceDir) : null;
  const present = Boolean(dir && existsSync(dir) && statSync(dir).isDirectory());

  // Bound BY HASH to the run that is being judged. A record whose fingerprint is absent or
  // disagrees is stale: it describes a different tree, and a stale PASS is the failure mode
  // this binding exists to remove.
  let staleReason = null;
  if (fromRoute) {
    if (!fromRoute.ran) staleReason = "the current route did not run the comparison, so this file describes a different run";
    else if (fromRoute.ran.status !== "PASS") staleReason = `the current route's comparison ${fromRoute.ran.status}ed`;
    // AN UNBOUND RECORD IS STALE. A comparison file carrying no build fingerprint cannot say
    // which run produced it, and "cannot say" must not read the same as "this one" — that is
    // precisely how a leftover PASS satisfied a later, different build.
    else if (!rc.buildFingerprint)
      staleReason = "the record carries no buildFingerprint, so it cannot say which run produced it";
    else if (fromRoute.fingerprint && rc.buildFingerprint !== fromRoute.fingerprint)
      staleReason = `recorded against build ${rc.buildFingerprint}, the current run is ${fromRoute.fingerprint}`;
  }
  return {
    status: staleReason ? NOT_RUN : rc.status,
    stale: Boolean(staleReason),
    reason: staleReason,
    fromRoute: Boolean(fromRoute),
    path, evidenceDir: dir, evidencePresent: present,
    fingerprint: fromRoute?.fingerprint ?? rc.buildFingerprint ?? null,
    screen: rc.screen ?? null,
    invariants: (rc.invariants ?? []).map((i) => ({ id: i.id, status: i.status })),
  };
}

/** The generated readiness artifacts: the verify record, the Companion readiness page, results/*.json. */
export function readinessArtifacts(root) {
  const out = [];
  const add = (p) => { if (existsSync(p) && statSync(p).isFile()) out.push(p); };
  add(join(root, ".playdreams", "var", "state", "feature-verify.json"));
  const companion = join(root, ".playdreams", "var", "companion");
  if (existsSync(companion))
    for (const f of readdirSync(companion))
      if (/readiness/i.test(f) && /\.(html|md|json)$/i.test(f)) add(join(companion, f));
  const results = join(root, "results");
  if (existsSync(results))
    for (const f of readdirSync(results)) if (f.endsWith(".json")) add(join(results, f));
  return out;
}

export function scanArtifact(path, text) {
  const found = [];
  text.split(/\r?\n/).forEach((line, i) => {
    for (const p of CLAIM_PATTERNS) {
      const m = line.match(p.re);
      if (m) found.push({ path, line: i + 1, phrase: p.id, text: line.trim().slice(0, 160) });
    }
  });
  return found;
}

/** Every gate line an artifact carries must still carry its exact non-claim suffix. */
export function scanSuffixes(path, text) {
  const bad = [];
  text.split(/\r?\n/).forEach((line, i) => {
    for (const [gate, suffix] of Object.entries(NON_CLAIMS)) {
      if (!line.includes(`${gate}:`)) continue;
      if (!line.includes(suffix))
        bad.push({ path, line: i + 1, gate, expected: suffix, text: line.trim().slice(0, 160) });
    }
  });
  return bad;
}

// `final: true` is the FINAL-MODE contract. In its default mode this lint answers a
// narrow question — does any committed artifact CLAIM resemblance it cannot back —
// and a build with no such phrase passes while `referenceComparison` sits at NOT RUN.
// That gap let a whole reference build be called done having never been compared to
// its footage. In final mode the absence of the comparison is itself the failure:
// `readinessOk()` (NOT RUN is never a pass) stops being an exported opinion nothing
// consults and becomes the verdict.
//
// APPLICABILITY. Final mode used to demand PASS unconditionally, which made a clean 3D run
// IMPOSSIBLE: the route classifies the comparison UNVERIFIED because its invariants are
// layout-based and cannot judge a physics build, and then this lint demanded the very PASS
// the route had just declined to produce. On an unvalidated dimension the requirement is a
// CURRENT-RUN UNVERIFIED RECORD — not a PASS, and not the absence of a record either, which
// would let "we never ran it" and "it cannot judge this" look identical.
export function lint(root = HARNESS_ROOT, { final = false, routeResult = null } = {}) {
  const rc = readReferenceComparison(root, routeResult);
  const calibration = routeResult?.calibration ?? { status: "validated", dimension: "2d" };
  const artifacts = readinessArtifacts(root);
  const claims = [], suffixes = [];
  for (const p of artifacts) {
    const text = readFileSync(p, "utf8");
    claims.push(...scanArtifact(p, text));
    suffixes.push(...scanSuffixes(p, text));
  }
  // A resemblance claim is backed ONLY by a passing comparison. An UNVERIFIED comparison
  // backs nothing — if anything it is the strongest reason not to claim resemblance.
  const backed = rc.status === "PASS" && rc.evidencePresent && !rc.stale;
  const problems = [];
  for (const c of claims)
    if (!backed)
      problems.push(
        `${relative(root, c.path)}:${c.line} claims "${c.phrase}" while referenceComparison is ` +
          `${rc.status}${rc.status === "PASS" && !rc.evidencePresent ? " with no evidence bundle on disk" : ""} — ${c.text}`,
      );
  for (const s of suffixes)
    problems.push(`${relative(root, s.path)}:${s.line} states ${s.gate} without its non-claim "${s.expected}" — ${s.text}`);
  if (final) {
    if (calibration.status === "unvalidated") {
      // The comparison cannot judge this build, and that has to be recorded BY THIS RUN.
      if (rc.status !== "UNVERIFIED" || rc.fromRoute !== true)
        problems.push(
          `FINAL MODE on an UNVALIDATED route (dimension=${calibration.dimension}): referenceComparison is ${rc.status}, and what is required here is a CURRENT-RUN UNVERIFIED record. ` +
            "A leftover PASS from another run does not satisfy this, and neither does silence — run reference-route.mjs so the outcome describes this build.",
        );
    } else if (!readinessOk({ referenceComparison: rc.status })) {
      problems.push(
        `FINAL MODE: referenceComparison is ${rc.status}${rc.reason ? ` (${rc.reason})` : ""} — a reference build may not be called done without it. ` +
          "NOT RUN is never a pass. Run reference-compare.mjs against the pinned footage frames, then re-check.",
      );
    } else if (!rc.evidencePresent) {
      problems.push(
        "FINAL MODE: referenceComparison says PASS but its evidence bundle is not on disk — a PASS nobody can re-open is a claim, not a record.",
      );
    }
  }
  return {
    ok: problems.length === 0, root, final, calibration, referenceComparison: rc,
    artifacts: artifacts.map((p) => relative(root, p)),
    claims, alteredSuffixes: suffixes, problems,
    lines: readinessLines({ referenceComparison: rc.status }),
  };
}

export function parseArgs(argv) {
  const o = { root: null, json: null, render: false, final: false };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) throw new Error(`unexpected argument "${argv[i]}"`);
    const [flag, inline] = argv[i].slice(2).split("=");
    if (!(flag in o)) throw new Error(`unknown flag --${flag}`);
    if (flag === "render" || flag === "final") {
      o[flag] = inline === undefined ? true : inline !== "false";
      continue;
    }
    const val = inline ?? argv[++i];
    if (val === undefined) throw new Error(`--${flag} needs a value`);
    o[flag] = val;
  }
  return o;
}

export function run(argv, log = console.log) {
  const o = parseArgs(argv);
  const root = o.root ? resolve(o.root) : HARNESS_ROOT;
  const r = lint(root, { final: o.final });
  for (const l of r.lines) log(l);
  if (o.render) return { ok: true, result: r };
  log(
    `readiness-claims: ${r.artifacts.length} artifact(s) scanned under ${root}${o.final ? " (FINAL MODE — the comparison must have PASSED)" : ""}`,
  );
  for (const p of r.problems) log(`  ${p}`);
  if (r.claims.length && r.ok)
    log(`  ${r.claims.length} resemblance claim(s), each backed by ${r.referenceComparison.evidenceDir}`);
  log(r.ok ? "readiness-claims: PASS" : "readiness-claims: FAIL");
  if (o.json) writeFileSync(o.json, `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...r }, null, 1)}\n`);
  return { ok: r.ok, result: r };
}

const invokedDirectly = process.argv[1]?.replaceAll("\\", "/").endsWith("readiness-claims.mjs");
if (invokedDirectly) {
  try {
    const { ok } = run(process.argv.slice(2));
    process.exit(ok ? 0 : 1);
  } catch (err) {
    process.stderr.write(`readiness-claims: ${err.message}\n`);
    process.exit(2);
  }
}
