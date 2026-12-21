// Output modes for the external Codex review wrapper (codex integration plan §2.8): the schema the
// reviewer's final message must satisfy in SCHEMA mode, and the in-house validator for it (zero
// dependencies — no ajv). The mode is chosen BEFORE launch and recorded in meta.json; a run is
// judged only by the mode it was launched in.
//
// SCHEMA MODE HAS NO PROSE FALLBACK. A final message that is not one JSON object satisfying
// .playdreams/schemas/codex-review-output.schema.json makes the run INVALID. Falling back to the
// legacy regexes would silently downgrade the contract the run was launched under (plan §5).
//
// RUN VALIDITY IS NOT THE REVIEW VERDICT. Everything here decides whether the run can be trusted
// (it read this machine, it reviewed the recorded bytes, its output is well-formed and coherent);
// the reviewer's own `verdict` is reported beside it, untouched. A valid run with a `fail` verdict
// is a working reviewer finding real defects.
import { readFileSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { escapesDir } from "./win-cmd.mjs";

// THE DEFAULT OUTPUT MODE — one value. Flipped to "schema" on 2026-11-07 after Probe A passed
// (its record is in the harness repo's research notes). `--output-mode legacy` selects
// the prose contract per run; a schema run whose OUTPUT FORMAT is invalid prints that command.
export const DEFAULT_OUTPUT_MODE = "schema";
export const OUTPUT_MODES = Object.freeze(["schema", "legacy"]);

export const SCHEMA_REL = ".playdreams/schemas/codex-review-output.schema.json";
export const SCHEMA_URL = new URL("../../schemas/codex-review-output.schema.json", import.meta.url);
export const REFUSAL_TOKEN = "CANNOT-READ-LOCALLY";
/** Absolute path of the schema file, for `codex exec --output-schema` (its -C root is elsewhere). */
export const schemaPath = () => fileURLToPath(SCHEMA_URL);

// String length caps per property name (characters), and array caps. Not schema keywords: strict
// structured output may reject maxLength/maxItems, so the schema stays in the strict subset and
// the prompt states these limits instead.
export const LIMITS = Object.freeze({
  strings: {
    token: 200,
    witnessPath: 1024,
    manifestHash: 128,
    summary: 4000,
    file: 512,
    section: 300,
    title: 300,
    requirement: 1500,
    scenario: 3000,
    fix: 3000,
    unconfirmed: 1500,
  },
  findings: 60,
  unconfirmed: 5,
});

let cached = null;
export function loadOutputSchema() {
  cached ??= JSON.parse(readFileSync(SCHEMA_URL, "utf8"));
  return cached;
}

const typeOf = (v) =>
  v === null
    ? "null"
    : Array.isArray(v)
      ? "array"
      : Number.isInteger(v)
        ? "integer"
        : typeof v === "number"
          ? "number"
          : typeof v;

/**
 * Validate `value` against the JSON-Schema subset the review schema uses: type (string or list),
 * enum, required, properties, additionalProperties:false, items, minimum. Returns error strings.
 */
export function validateSchema(value, schema, at = "$") {
  const errors = [];
  if (schema.type) {
    const want = [].concat(schema.type);
    const got = typeOf(value);
    if (!want.includes(got) && !(got === "integer" && want.includes("number")))
      return [`${at}: expected ${want.join("|")}, got ${got}`];
  }
  if (schema.enum && !schema.enum.includes(value))
    errors.push(`${at}: ${JSON.stringify(value)} is not one of ${schema.enum.join(" | ")}`);
  if (typeof value === "number" && schema.minimum !== undefined && value < schema.minimum)
    errors.push(`${at}: ${value} is below the minimum ${schema.minimum}`);
  if (typeOf(value) === "object") {
    for (const k of schema.required ?? [])
      if (!(k in value)) errors.push(`${at}: missing required property "${k}"`);
    for (const [k, v] of Object.entries(value)) {
      const sub = schema.properties?.[k];
      if (sub) errors.push(...validateSchema(v, sub, `${at}.${k}`));
      else if (schema.additionalProperties === false)
        errors.push(`${at}: unexpected property "${k}"`);
    }
  }
  if (Array.isArray(value) && schema.items)
    for (const [i, v] of value.entries())
      errors.push(...validateSchema(v, schema.items, `${at}[${i}]`));
  return errors;
}

/** Length caps (LIMITS) over a schema-valid report. */
export function limitErrors(r) {
  const errors = [];
  const cap = (at, key, s) => {
    const max = LIMITS.strings[key];
    if (typeof s === "string" && max && s.length > max)
      errors.push(`${at}: ${s.length} chars exceeds the ${max}-char limit`);
  };
  for (const k of ["token", "witnessPath", "manifestHash"]) cap(`$.proof.${k}`, k, r.proof[k]);
  cap("$.summary", "summary", r.summary);
  if (r.findings.length > LIMITS.findings)
    errors.push(`$.findings: ${r.findings.length} findings exceeds the ${LIMITS.findings} limit`);
  r.findings.forEach((f, i) => {
    for (const k of ["file", "section", "title", "requirement", "scenario", "fix"])
      cap(`$.findings[${i}].${k}`, k, f[k]);
  });
  if (r.unconfirmed.length > LIMITS.unconfirmed)
    errors.push(`$.unconfirmed: ${r.unconfirmed.length} entries exceeds the ${LIMITS.unconfirmed}`);
  for (const [i, u] of r.unconfirmed.entries()) cap(`$.unconfirmed[${i}]`, "unconfirmed", u);
  return errors;
}

/** Same filesystem path? Separators and a trailing slash are ignored; case too on Windows. */
export function samePath(a, b, platform = process.platform) {
  const norm = (p) => {
    const s = String(p ?? "")
      .trim()
      .replace(/\\/g, "/")
      .replace(/\/+$/, "");
    return platform === "win32" ? s.toLowerCase() : s;
  };
  return a != null && b != null && norm(a) === norm(b);
}

/** A cited file as a manifest key: snapshot-relative posix, or null when it is outside it. */
export function manifestKey(file, snapshotRoot) {
  const s = String(file).trim();
  if (isAbsolute(s) || /^[A-Za-z]:[\\/]/.test(s)) {
    if (!snapshotRoot) return null;
    const rel = relative(snapshotRoot, s);
    return rel === "" || escapesDir(rel) || isAbsolute(rel) ? null : rel.replace(/\\/g, "/");
  }
  return s.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** Contradictions between the verdict and the findings (plan §2.8). */
export function contradictions(r) {
  const errors = [];
  const blocking = r.findings.filter((f) => f.severity === "P0" || f.severity === "P1");
  if (r.verdict === "pass" && blocking.length)
    errors.push(
      `contradiction: verdict "pass" with ${blocking.length} P0/P1 finding(s) (${blocking[0].title})`,
    );
  if (r.verdict === "fail" && r.findings.length === 0)
    errors.push('contradiction: verdict "fail" with no findings');
  return errors;
}

/**
 * Assess a schema-mode final message. `expected` carries token, witnessPath, witnessBytes and
 * manifestHash (null on a live review); `manifest` is the snapshot manifest (null on --live, which
 * has no manifest to bind cited files to). Returns { errors, report, reviewVerdict, proof }.
 */
export function assessSchemaReport(text, expected, { manifest = null, snapshotRoot = null } = {}) {
  // formatInvalid: the message is not JSON, or not schema-shaped — the case legacy mode covers.
  const fail = (errors, report = null, formatInvalid = false) => ({
    errors,
    report,
    formatInvalid,
    reviewVerdict: null,
    proof: { ok: false, refused: false, token: null, bytes: null, path: null, errors },
  });
  let r;
  try {
    r = JSON.parse(String(text ?? "").trim());
  } catch (err) {
    return fail(
      [
        `schema mode: the final message is not valid JSON (${err.message}) — there is no prose fallback`,
      ],
      null,
      true,
    );
  }
  const shape = validateSchema(r, loadOutputSchema());
  if (shape.length)
    return fail(
      shape.map((e) => `schema mode: output does not satisfy the schema — ${e}`),
      r,
      true,
    );
  const p = r.proof;
  if (p.token === REFUSAL_TOKEN) {
    const errors = ["the reviewer reported CANNOT-READ-LOCALLY — it had no filesystem access"];
    return { ...fail(errors, r), proof: { ...fail(errors).proof, refused: true } };
  }
  const proofErrors = [];
  if (p.token !== expected.token)
    proofErrors.push(
      `proof.token mismatch: got ${JSON.stringify(p.token)}, expected ${JSON.stringify(expected.token)}`,
    );
  if (!samePath(p.witnessPath, expected.witnessPath))
    proofErrors.push(
      `proof.witnessPath mismatch: got ${JSON.stringify(p.witnessPath)}, expected ${JSON.stringify(expected.witnessPath)}`,
    );
  if (p.witnessBytes !== expected.witnessBytes)
    proofErrors.push(
      `proof.witnessBytes mismatch for ${expected.witnessPath}: got ${p.witnessBytes}, expected ${expected.witnessBytes}`,
    );
  if (p.manifestHash !== (expected.manifestHash ?? null))
    proofErrors.push(
      `proof.manifestHash mismatch: got ${JSON.stringify(p.manifestHash)}, expected ${JSON.stringify(expected.manifestHash ?? null)}`,
    );
  const errors = [...limitErrors(r), ...proofErrors];
  if (manifest) {
    const known = new Set(Object.keys(manifest.files ?? {}));
    if (manifest.patch?.path) known.add(manifest.patch.path);
    r.findings.forEach((f, i) => {
      if (f.file === null) return;
      const key = manifestKey(f.file, snapshotRoot);
      if (!key || !known.has(key))
        errors.push(
          `$.findings[${i}].file ${JSON.stringify(f.file)} is not in the snapshot manifest`,
        );
    });
  }
  errors.push(...contradictions(r));
  return {
    errors,
    report: r,
    formatInvalid: false,
    reviewVerdict: r.verdict,
    proof: {
      ok: proofErrors.length === 0,
      refused: false,
      token: p.token,
      bytes: p.witnessBytes,
      path: p.witnessPath,
      errors: proofErrors,
    },
  };
}

// The printed side (rerun command, fallback, report, result lines, headline).
export {
  headline,
  legacyRerunCommand,
  renderReport,
  resultLines,
  schemaFallback,
} from "./codex-review-render.mjs";
