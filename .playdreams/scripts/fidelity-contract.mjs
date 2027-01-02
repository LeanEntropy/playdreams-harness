// fidelity-contract — the DECLARATION and the MEASUREMENT PROTOCOL for behavioural invariants.
// Pure: node builtins only, no filesystem, no argv, no engine. `run-fidelity.mjs` is the impure
// half; `fidelity-evaluate.mjs` decides.
//
// THE DEFECT FAMILY THIS EXISTS FOR. Every runtime gate in this tree proves the game RUNS —
// boot-smoke scans for runtime errors, unity-playmode-smoke reads the console, web-smoke asserts a
// console-clean boot and a progression counter. None of them proves the game PLAYS RIGHT. In the
// R&D run this was extracted from, four gameplay defects passed every gate and were found by a
// human with a mouse: a board locked flat that should have been several ranks deep, a shot that
// lobbed and hit its target on the way down instead of flying direct, z-fighting on coplanar
// contact faces, and a stack rendered several times too dark.
//
// READ THIS BEFORE BELIEVING THE HEADER ABOVE. This module catches ONE of those four outright, and
// only because somebody DECLARED the invariant — and in the real incident that declaration was
// written AFTER a human found the bug. It makes an invariant declarable and enforced once
// declared. IT DOES NOT INVENT THE INVARIANT. An undeclared behaviour is exactly as unguarded here
// as it was before this file existed. See `.playdreams/agent-extensions/` and the runner header
// for the per-defect breakdown; do not let this grow a claim it cannot pay for.
//
// WHY A LINE PROTOCOL AND NOT AN ENGINE API. The probe body is necessarily engine-side and
// game-specific — the quantity "world-space rise of the projectile before it arrives" can only be
// read by code that knows what the projectile is. But the game directory is SELF-CONTAINED, so the
// probe may not preload a harness helper to report with. What crosses the boundary is therefore
// the cheapest thing every engine already has: a line on stdout. Godot `print()`, Unity
// `Debug.Log`, a web probe's `console.log` all satisfy it unchanged, which is what makes the
// declaration, the runner contract and the verdict engine-agnostic even though the probe is not.

// ── the measurement line ─────────────────────────────────────────────────────
// A probe reports ONE measurement per line, anywhere in its stdout, interleaved with whatever else
// it prints:
//
//   [FIDELITY] name=shot.peak_rise value=0.07 label=L01
//
// `name` and `value` are required; every other key=value pair is carried through as metadata and
// only `label` is ever printed back. Whitespace-separated, so no key or value may contain a space —
// a label is an identifier (a level id, a scenario name), never a sentence.
export const FIDELITY_PREFIX = "[FIDELITY]";
export const FIDELITY_LINE_EXAMPLE = `${FIDELITY_PREFIX} name=shot.peak_rise value=0.07 label=L01`;
const LINE_RE = /^\s*\[FIDELITY\]\s+(.*)$/;

// Pure: every measurement line in a probe's combined output, in emission order.
// Returns { samples: [{ name, value, label?, raw }], malformed: [{ raw, reason }] }.
//
// A malformed line is NEVER dropped silently. A probe that emits `value=NaN` or forgets `name=` has
// measured nothing, and a parser that skips the line hands the evaluator a clean-looking empty set
// — the vacuous pass, one layer down.
export function parseMeasurements(output) {
  const samples = [];
  const malformed = [];
  for (const raw of String(output ?? "").split(/\r?\n/)) {
    const m = raw.match(LINE_RE);
    if (!m) continue;
    const fields = {};
    for (const tok of m[1].trim().split(/\s+/)) {
      const eq = tok.indexOf("=");
      if (eq <= 0) continue;
      fields[tok.slice(0, eq)] = tok.slice(eq + 1);
    }
    const line = raw.trim();
    if (!fields.name) {
      malformed.push({ raw: line, reason: "no `name=` field" });
      continue;
    }
    if (!("value" in fields)) {
      malformed.push({ raw: line, reason: "no `value=` field" });
      continue;
    }
    const value = parseValue(fields.value);
    if (value === undefined) {
      malformed.push({
        raw: line,
        reason: `value ${JSON.stringify(fields.value)} is not a finite number or true/false`,
      });
      continue;
    }
    samples.push({
      name: fields.name,
      value,
      ...(fields.label ? { label: fields.label } : {}),
      raw: line,
    });
  }
  return { samples, malformed };
}

// Pure: a measurement value is a finite number or a boolean. `undefined` means "not a value" —
// deliberately not `null`, which a caller could mistake for a measured zero.
export function parseValue(text) {
  if (text === "true") return true;
  if (text === "false") return false;
  // `Number("")` is 0 and `Number(" ")` is 0, so an EMPTY `value=` would otherwise parse as a
  // measured zero — a fabricated measurement standing in for one the probe failed to produce.
  if (!String(text).trim()) return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

// Pure: group samples by measure name, preserving emission order.
export function groupSamples(samples) {
  const by = new Map();
  for (const s of samples) {
    if (!by.has(s.name)) by.set(s.name, []);
    by.get(s.name).push(s);
  }
  return by;
}

// ── the declaration ──────────────────────────────────────────────────────────
// The authored file (`.playdreams/var/fidelity/invariants.json`) — COMMITTED, because it is a
// design claim about the game, not runtime state:
//
//   {
//     "schemaVersion": 1,
//     "probe": { "godot": { "scene": "res://tests/fidelity/probe.tscn" } },
//     "invariants": [
//       {
//         "id": "shot-flies-direct",
//         "statement": "the shot flies direct — world-space rise before arrival stays under one ball radius",
//         "measure": "shot.peak_rise",
//         "predicate": { "max": 0.25 },
//         "aggregate": "all",
//         "unit": "m"
//       }
//     ]
//   }
//
// `statement` is mandatory and is prose on purpose: an invariant nobody can state in one sentence
// is not an invariant, it is a number somebody wanted to watch.

export const SCHEMA_VERSION = 1;
export const AGGREGATES = Object.freeze(["all", "min", "max", "mean", "first", "last"]);
// Every predicate operator. At least one must be present — a predicate that asserts nothing is a
// declaration error and is refused at validation, not tolerated into a passing run.
export const OPERATORS = Object.freeze(["min", "max", "equals", "tolerance", "isTrue", "isFalse"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Pure: validate a parsed declaration. Returns { ok, errors: [string], invariants: [...] }.
// Errors are FATAL by design — a declaration the harness cannot read is not "zero invariants",
// it is a broken instrument, and the runner reports it as such rather than as an empty census.
export function validateDeclaration(decl) {
  const errors = [];
  if (decl == null || typeof decl !== "object" || Array.isArray(decl)) {
    return { ok: false, errors: ["the declaration is not a JSON object"], invariants: [] };
  }
  if (decl.schemaVersion !== SCHEMA_VERSION) {
    errors.push(
      `schemaVersion must be ${SCHEMA_VERSION}, got ${JSON.stringify(decl.schemaVersion)}`,
    );
  }
  const list = decl.invariants;
  if (!Array.isArray(list)) {
    errors.push(
      "`invariants` must be an array (an absent array is a broken file, not zero invariants)",
    );
    return { ok: false, errors, invariants: [] };
  }
  const seen = new Set();
  list.forEach((inv, i) => {
    const at = `invariants[${i}]`;
    if (inv == null || typeof inv !== "object" || Array.isArray(inv)) {
      errors.push(`${at} is not an object`);
      return;
    }
    if (!ID_RE.test(String(inv.id ?? ""))) {
      errors.push(`${at}.id must match ${ID_RE} — got ${JSON.stringify(inv.id)}`);
    } else if (seen.has(inv.id)) {
      errors.push(`${at}.id ${JSON.stringify(inv.id)} is declared twice`);
    } else {
      seen.add(inv.id);
    }
    if (!(typeof inv.statement === "string" && inv.statement.trim())) {
      errors.push(`${at}.statement is required — say in one sentence what must be true`);
    }
    if (!ID_RE.test(String(inv.measure ?? ""))) {
      errors.push(
        `${at}.measure must name the probe's \`name=\` field — got ${JSON.stringify(inv.measure)}`,
      );
    }
    if (inv.aggregate != null && !AGGREGATES.includes(inv.aggregate)) {
      errors.push(
        `${at}.aggregate must be one of ${AGGREGATES.join(" | ")} — got ${JSON.stringify(inv.aggregate)}`,
      );
    }
    errors.push(...predicateErrors(inv.predicate, at));
  });
  return { ok: errors.length === 0, errors, invariants: errors.length === 0 ? list : [] };
}

// Pure: the predicate's own rules. Split out because "asserts nothing" is the single most
// important one and it deserves to be readable.
export function predicateErrors(p, at) {
  const errors = [];
  if (p == null || typeof p !== "object" || Array.isArray(p)) {
    return [`${at}.predicate is required and must be an object`];
  }
  const keys = Object.keys(p);
  const unknown = keys.filter((k) => !OPERATORS.includes(k));
  if (unknown.length) errors.push(`${at}.predicate has unknown operator(s): ${unknown.join(", ")}`);
  const asserting = keys.filter((k) => k !== "tolerance" && OPERATORS.includes(k));
  if (asserting.length === 0) {
    errors.push(
      `${at}.predicate asserts nothing — declare at least one of ${OPERATORS.filter((o) => o !== "tolerance").join(" | ")}. ` +
        "A predicate with no operator would pass over any measurement, which is the vacuous pass this contract refuses.",
    );
  }
  for (const k of ["min", "max", "equals", "tolerance"]) {
    if (k in p && !Number.isFinite(p[k]))
      errors.push(`${at}.predicate.${k} must be a finite number`);
  }
  for (const k of ["isTrue", "isFalse"]) {
    if (k in p && p[k] !== true) {
      errors.push(
        `${at}.predicate.${k} must be literally \`true\` (write the operator you mean, never \`${k}: false\`)`,
      );
    }
  }
  if ("tolerance" in p && !("equals" in p)) {
    errors.push(`${at}.predicate.tolerance is only meaningful beside \`equals\``);
  }
  if ("isTrue" in p && "isFalse" in p)
    errors.push(`${at}.predicate declares both isTrue and isFalse`);
  return errors;
}

// Pure: the probe launch spec for an engine, or null. Shape is engine-keyed so one declaration can
// carry a Godot probe and a Unity one without either pretending to be the other.
export function probeSpecFor(decl, engine) {
  const p = decl?.probe;
  if (p == null || typeof p !== "object") return null;
  const spec = p[engine];
  if (spec == null || typeof spec !== "object") return null;
  return spec;
}
