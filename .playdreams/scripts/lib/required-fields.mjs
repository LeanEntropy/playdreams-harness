// PRESENT IS NOT POPULATED. `{}` and `[]` are truthy and not null, so every presence check in
// reference-measurements.mjs passed them: a required field holding an empty container read as
// filled while it said nothing. Split out because that module is frozen at its line ceiling.

export const emptyContainer = (v) =>
  Array.isArray(v)
    ? v.length === 0
    : v !== null && typeof v === "object" && Object.keys(v).length === 0;

// The fields a measurement record owes, by kind (each kind's own presence check still runs).
const REQUIRED_BY_KIND = {
  layout: ["aspect", "resolution"],
  timing: ["sourceRegion", "eventEdges"],
};

export function emptyRequiredProblems(m, where) {
  const fields = ["what", "value", "evidenceImage", ...(REQUIRED_BY_KIND[m?.kind] ?? [])];
  if (m?.startAnchored === true) fields.push("progressReadout");
  return fields
    .filter((k) => emptyContainer(m?.[k]))
    .map(
      (k) =>
        `${where}: \`${k}\` is present but empty ({} or []) — a required field must say something`,
    );
}
