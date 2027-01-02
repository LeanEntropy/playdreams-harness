// Closed schema subset used by the package. Only local definitions.
export function matches(schema, value) {
  return matchesNode(schema,value);
  function matchesNode(s,v) {
    if (s.$ref) return matchesNode(schema.$defs[s.$ref.slice(8)],v);
    if (s.type === "boolean") return typeof v === "boolean";
    if (s.type === "integer" || s.type === "number")
      return (s.type === "integer" ? Number.isSafeInteger(v) : Number.isFinite(v)) && v >= s.minimum && (s.maximum === undefined || v <= s.maximum);
    if (s.oneOf) return s.oneOf.filter(option => matchesNode(option,v)).length === 1;
    if ("const" in s) return v === s.const;
    if (s.enum) return s.enum.includes(v);
    if (s.type === "string") return typeof v === "string" &&
      !(v.length < s.minLength || v.length > s.maxLength) && (!s.pattern || new RegExp(s.pattern).test(v));
    if (s.type === "array") return Array.isArray(v) && v.length >= (s.minItems ?? 0) && v.length <= s.maxItems && v.every((x,i) => matchesNode(s.prefixItems?.[i] ?? s.items,x));
    return s.type === "object" && v && typeof v === "object" && !Array.isArray(v) &&
      (s.required ?? []).every(k => Object.hasOwn(v,k)) &&
      Object.keys(v).every(k => (!s.propertyNames || matchesNode(s.propertyNames,k)) &&
        (Object.hasOwn(s.properties ?? {},k) ? matchesNode(s.properties[k],v[k]) :
          typeof s.additionalProperties === "object" && matchesNode(s.additionalProperties,v[k])));
  }
}
