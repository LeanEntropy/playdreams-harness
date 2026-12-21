// The JSON Schema subset the action registry validates in-process, zero deps: type (object, array,
// string, number, integer, boolean), properties, required, additionalProperties: false, items,
// enum, minItems/maxItems, minLength/maxLength, pattern, minimum/maximum. A schema that uses any
// other keyword is refused at load time, so a typo can never silently skip a check.
const KNOWN = new Set([
  "type",
  "description",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "minItems",
  "maxItems",
  "minLength",
  "maxLength",
  "pattern",
  "minimum",
  "maximum",
  "default",
]);
const MAX_ERRORS = 10;

const typeOk = (t, v) =>
  t === "object"
    ? v !== null && typeof v === "object" && !Array.isArray(v)
    : t === "array"
      ? Array.isArray(v)
      : t === "integer"
        ? Number.isInteger(v)
        : t === "number"
          ? typeof v === "number" && Number.isFinite(v)
          : typeof v === t;

/** Problems with the schema itself: unknown keywords, or an object schema left open. */
export function schemaProblems(schema, at = "schema") {
  if (!schema || typeof schema !== "object") return [`${at} is not a schema`];
  const out = [];
  for (const k of Object.keys(schema)) if (!KNOWN.has(k)) out.push(`${at} uses unsupported ${k}`);
  if (schema.type === "object") {
    if (schema.additionalProperties !== false)
      out.push(`${at} must set additionalProperties: false`);
    for (const [k, s] of Object.entries(schema.properties ?? {}))
      out.push(...schemaProblems(s, `${at}.${k}`));
  }
  if (schema.type === "array" && schema.items) out.push(...schemaProblems(schema.items, `${at}[]`));
  return out;
}

// A schema may name the replacement of an old field under this Symbol key ({ old: "new" }). Symbol
// keys never serialize, so the hint costs the published tool schema nothing.
export const RENAMED_FIELDS = Symbol.for("playdreams.renamedFields");
function renamedHint(schema, k) {
  const to = Object.hasOwn(schema[RENAMED_FIELDS] ?? {}, k) ? schema[RENAMED_FIELDS][k] : null;
  return typeof to === "string" ? ` — use ${to}` : "";
}

function walk(schema, v, at, out) {
  if (out.length >= MAX_ERRORS) return;
  if (schema.type && !typeOk(schema.type, v))
    return void out.push(`${at}: expected ${schema.type}`);
  if (schema.enum && !schema.enum.includes(v)) return void out.push(`${at}: not an allowed value`);
  if (typeof v === "string") {
    if (schema.minLength !== undefined && v.length < schema.minLength) out.push(`${at}: too short`);
    if (schema.maxLength !== undefined && v.length > schema.maxLength) out.push(`${at}: too long`);
    if (schema.pattern && !new RegExp(schema.pattern).test(v)) out.push(`${at}: bad format`);
  }
  if (typeof v === "number") {
    if (schema.minimum !== undefined && v < schema.minimum) out.push(`${at}: below minimum`);
    if (schema.maximum !== undefined && v > schema.maximum) out.push(`${at}: above maximum`);
  }
  if (Array.isArray(v)) {
    if (schema.minItems !== undefined && v.length < schema.minItems)
      out.push(`${at}: too few items`);
    if (schema.maxItems !== undefined && v.length > schema.maxItems)
      out.push(`${at}: too many items`);
    if (schema.items) for (const [i, x] of v.entries()) walk(schema.items, x, `${at}[${i}]`, out);
  }
  if (schema.type === "object") {
    const props = schema.properties ?? {};
    // Unknown fields first: with many required fields the error cap must not hide a stray one.
    const known = [];
    for (const [k, x] of Object.entries(v)) {
      const name = String(k).slice(0, 64);
      if (!Object.hasOwn(props, k))
        out.push(`${at}.${name}: unknown field${renamedHint(schema, k)}`);
      else known.push([k, x, name]);
    }
    for (const k of schema.required ?? [])
      if (!Object.hasOwn(v, k)) out.push(`${at}.${k}: required`);
    for (const [k, x, name] of known) walk(props[k], x, `${at}.${name}`, out);
  }
}

/** `value` with every absent property that declares a `default` filled in (nested objects too). */
export function applyDefaults(schema, value) {
  if (schema?.type !== "object" || !value || typeof value !== "object" || Array.isArray(value))
    return value;
  const out = { ...value };
  for (const [k, s] of Object.entries(schema.properties ?? {})) {
    if (Object.hasOwn(out, k)) out[k] = applyDefaults(s, out[k]);
    else if (s && Object.hasOwn(s, "default")) out[k] = structuredClone(s.default);
  }
  return out;
}

/** The validation errors of `value` against `schema` (at most 10), [] when it is valid. */
export function validateArgs(schema, value) {
  const out = [];
  walk(schema, value, "args", out);
  return out.slice(0, MAX_ERRORS);
}
