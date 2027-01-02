// An agent's `wrong:` against an owner's ruling leaves the ruling on (agent-memory.mjs switchOff). This
// tells the owner, once: one line per objection in the Stop message (lib/correction-nudge.mjs). No question.
import { MEMORY_ROLES, mutate, readMemory } from "./agent-memory.mjs";
import { displayNames } from "./roles-derive.mjs";

const unseen = (e) => (e.status === "active" ? (e.objections ?? []).filter((o) => !o.shown) : []);

/** The lines the owner has not seen yet, marked as seen. */
export function takeObjections(root) {
  const lines = [];
  for (const role of Object.keys(MEMORY_ROLES)) {
    if (!readMemory(root, role).some((e) => unseen(e).length)) continue;
    const taken = mutate(root, role, (all) => {
      const fresh = all.flatMap(({ entry: e }) => (e ? unseen(e).map((o) => ({ e, o })) : []));
      for (const { o } of fresh) o.shown = true;
      return fresh;
    });
    const name = displayNames([role])[role] ?? role;
    for (const { e, o } of taken)
      lines.push(
        `[memory] An agent objects to your ruling for ${name}, "${e.rule}" (${e.id}): ${o.reason}. The ruling stays on; tell the agent if it should change.`,
      );
  }
  return lines;
}
