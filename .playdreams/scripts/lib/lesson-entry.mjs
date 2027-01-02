import { splitRule } from "./agent-memory.mjs";

/** The project memory entry a persona's approved lesson becomes; the approval is its proof. */
export const memoryEntryFor = (route, c) => ({
  role: route.role,
  kind: "ruling",
  ...splitRule(c.lesson),
  proof: {
    type: "owner",
    ref: `approved lesson ${c.id} (${[c.evidence ?? []].flat().join("; ")})`.slice(0, 300),
  },
  origin: `lesson:${c.id}`,
});
