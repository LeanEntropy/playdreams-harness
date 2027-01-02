// Which memory of a role fits a task: its entries (lib/agent-memory.mjs) and the sections of its old log
// (lib/memory-log-index.mjs), matched by lib/memory-select.mjs and rendered for lib/memory-block.mjs.
import { readMemory } from "./agent-memory.mjs";
import { resolveProjectEngine } from "./game-dir-config.mjs";
import { buildBlock, renderEntry, renderSection } from "./memory-block.mjs";
import { logIndex, sectionText } from "./memory-log-index.mjs";
import { selectMemory, terms } from "./memory-select.mjs";
import { constraintsSection } from "./owner-constraints.mjs";

/** Memory entries and log sections of a role as selection items. `all` keeps what is switched off. */
export function memoryItems(root, agent, { now, all = false } = {}) {
  const entries = readMemory(root, agent);
  const off = new Set(entries.filter((e) => e.suppress).map((e) => e.id));
  const items = [];
  for (const row of logIndex(root, agent, now ? { now } : {}))
    if (all || (!row.off && !off.has(row.id)))
      items.push({ id: row.id, title: row.title, body: row.words, row, proven: false });
  for (const e of entries)
    if (!e.suppress && (all || e.status === "active"))
      items.push({
        id: e.id,
        title: e.rule,
        body: terms(e.reason),
        where: e.where,
        entry: e,
        proven: true,
      });
  return { items, off };
}

/** The items for `task` as buildBlock takes them: `{ matched, general, any, off }`. */
export function chooseMemory(root, agent, { task = [], now, skip = [] } = {}) {
  const { items, off } = memoryItems(root, agent, { now });
  const chosen = selectMemory(items, task, { engine: resolveProjectEngine(root) });
  const render = (i) => ({
    id: i.id,
    title: i.title,
    text: i.entry ? renderEntry(i.entry) : renderSection(i.row, sectionText(root, i.row)),
  });
  const fresh = (list) => list.filter((i) => !skip.includes(i.id)).map(render);
  return {
    matched: fresh(chosen.matched),
    general: fresh(chosen.general),
    any: items.length > 0,
    off,
  };
}

/** A block of only the owner's standing rules; "" when there are none. Never throws. */
export function rulesBlock(root, agent) {
  try {
    const constraints = constraintsSection(root, agent).text;
    return constraints ? buildBlock({ constraints }).block : "";
  } catch {
    return "";
  }
}
