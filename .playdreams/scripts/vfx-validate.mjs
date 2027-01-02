#!/usr/bin/env node
// vfx-validate — validate a vfx-plan.json against vfx-plan-schema.json (replaces the manual
// `node -e` shape one-liner the skill used to carry). Deps-free: a MINIMAL draft-07 SUBSET checker
// covering exactly the constructs the VFX schema uses — type (incl. integer), required,
// properties, additionalProperties (false | schema), enum, oneOf, $ref (#/definitions/*), items,
// pattern, minimum, maximum. No ajv, no dependency (same posture as ui-resolve's deps-free check).
// Pure validateVfxPlan(plan, schema) -> { ok, errors[] }; thin CLI prints a JSON verdict, exit 0/1,
// and degrades gracefully when the plan (or schema) is absent.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { VFX_PLAN } from "./vfx-readiness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
// The schema ships under .playdreams/ui-schemas/ (sibling family to the ui-*-schema.json set).
export const VFX_SCHEMA = join(HERE, "..", "ui-schemas", "vfx-plan-schema.json");

const typeOf = (v) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);
const matchesType = (v, t) =>
  t === "integer"
    ? Number.isInteger(v)
    : t === "number"
      ? typeof v === "number"
      : t === "object"
        ? typeOf(v) === "object"
        : typeOf(v) === t;

function resolveRef(ref, rootSchema) {
  // Only local pointers like "#/definitions/effect" are used by this schema.
  const parts = String(ref).replace(/^#\//, "").split("/");
  let node = rootSchema;
  for (const p of parts) node = node?.[p];
  return node ?? {};
}

// Validate `data` against `schema`, collecting human error strings. `rootSchema` resolves $refs.
export function validateNode(data, schema, rootSchema, path = "", errors = []) {
  if (!schema || typeof schema !== "object") return errors;
  if (schema.$ref)
    return validateNode(data, resolveRef(schema.$ref, rootSchema), rootSchema, path, errors);

  const at = path || "(root)";

  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(data, t))) {
      errors.push(`${at}: expected type ${types.join("|")}, got ${typeOf(data)}`);
      return errors; // type is wrong — deeper checks would be noise
    }
  }

  if (schema.enum && !schema.enum.includes(data))
    errors.push(`${at}: "${data}" not in enum [${schema.enum.join(", ")}]`);

  if (schema.oneOf) {
    const ok = schema.oneOf.filter(
      (sub) => validateNode(data, sub, rootSchema, path, []).length === 0,
    );
    if (ok.length !== 1)
      errors.push(`${at}: must match exactly one of the allowed forms (matched ${ok.length})`);
  }

  if (typeof data === "number") {
    if (schema.minimum != null && data < schema.minimum)
      errors.push(`${at}: ${data} < minimum ${schema.minimum}`);
    if (schema.maximum != null && data > schema.maximum)
      errors.push(`${at}: ${data} > maximum ${schema.maximum}`);
  }

  if (typeof data === "string" && schema.pattern && !new RegExp(schema.pattern).test(data))
    errors.push(`${at}: "${data}" does not match pattern ${schema.pattern}`);

  if (
    typeOf(data) === "object" &&
    (schema.properties || schema.required || schema.additionalProperties !== undefined)
  ) {
    for (const req of schema.required ?? [])
      if (!(req in data)) errors.push(`${at}: missing required "${req}"`);
    for (const [key, val] of Object.entries(data)) {
      const sub = schema.properties?.[key];
      if (sub) validateNode(val, sub, rootSchema, path ? `${path}.${key}` : key, errors);
      else if (schema.additionalProperties === false)
        errors.push(`${at}: unexpected property "${key}"`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === "object")
        validateNode(
          val,
          schema.additionalProperties,
          rootSchema,
          path ? `${path}.${key}` : key,
          errors,
        );
    }
  }

  if (typeOf(data) === "array" && schema.items)
    data.forEach((el, i) => {
      validateNode(el, schema.items, rootSchema, `${path}[${i}]`, errors);
    });

  return errors;
}

// Public: validate a parsed plan against a parsed schema. Returns { ok, errors[] }.
export function validateVfxPlan(plan, schema) {
  if (plan == null) return { ok: false, errors: ["no vfx-plan (null/absent)"] };
  const errors = validateNode(plan, schema, schema, "");
  return { ok: errors.length === 0, errors };
}

// I/O helper: load the plan + schema from disk and validate. Injectable fs for tests.
export function validateVfxPlanFile({ planPath, schemaPath = VFX_SCHEMA, fsLike = nodeFs } = {}) {
  let schema;
  try {
    schema = JSON.parse(fsLike.readFileSync(schemaPath, "utf8"));
  } catch (e) {
    return {
      ok: false,
      errors: [`cannot read schema ${schemaPath}: ${e.message}`],
      planPath,
      absent: false,
    };
  }
  if (!planPath || !fsLike.existsSync(planPath))
    return {
      ok: false,
      errors: [`vfx-plan not found at ${planPath ?? "(unset)"}`],
      planPath,
      absent: true,
    };
  let plan;
  try {
    plan = JSON.parse(fsLike.readFileSync(planPath, "utf8"));
  } catch (e) {
    return {
      ok: false,
      errors: [`vfx-plan is not valid JSON: ${e.message}`],
      planPath,
      absent: false,
    };
  }
  return { ...validateVfxPlan(plan, schema), planPath, absent: false };
}

// CLI: node vfx-validate.mjs [--plan <path>] [--schema <path>] [--root <dir>]
// Defaults to <root>/.playdreams/var/jen/vfx-plan.json. JSON verdict to stdout; exit 0 ok / 1 fail.
// An absent plan is reported (absent:true) and exits 0 — "no plan to validate" is not a failure.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = flag("root") ?? ".";
  const planPath = flag("plan") ?? join(root, VFX_PLAN);
  const res = validateVfxPlanFile({ planPath, schemaPath: flag("schema") ?? VFX_SCHEMA });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok || res.absent ? 0 : 1);
}
