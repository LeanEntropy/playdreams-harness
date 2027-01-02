// One MCP server entry as a short hash, the same for every order of its fields.
import { createHash } from "node:crypto";

const sorted = (v) => {
  if (Array.isArray(v)) return v.map(sorted);
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(
    Object.keys(v)
      .sort()
      .map((k) => [k, sorted(v[k])]),
  );
};
export const canonicalJson = (v) => JSON.stringify(sorted(v)) ?? "";
export const entryHash = (v) =>
  createHash("sha256").update(canonicalJson(v)).digest("hex").slice(0, 16);
