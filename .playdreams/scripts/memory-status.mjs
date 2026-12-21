// THE SESSIONSTART MEMORY STATUS — the one-line [memory] / [auto-memory] notices the banner prints
// above the injected memory. Read-only and spawn-free: it runs inside SessionStart. Every notice is
// ONE line, printed only when something needs attention, at most STATUS_LINE_MAX chars — the banner
// re-injects its own output, and capTotalInjection drops memory sections once the whole banner
// passes its ceiling (memory-status-ceiling.test.mjs holds the sum). `record: true` (the hook's own
// entry only) appends one telemetry event naming which lines were active: the ablation record.
import nodeFs from "node:fs";
import { homedir as osHomedir } from "node:os";
import { join } from "node:path";
import { autoMemoryStatus } from "./lib/auto-memory.mjs";
import { markdownUnits, overflowSummaryLine } from "./lib/memory-units.mjs";
import { pendingOverflowNames } from "./lib/overflow-preserved.mjs";
import { injectMemory, truncationNotice } from "./memory-inject.mjs";
import { MEMORY_BUDGET_CHARS } from "./memory-write.mjs";
import { GAME_MEMORY, MEMORY_OVERFLOW_DIR } from "./paths.mjs";
import { appendEvent } from "./telemetry.mjs";

export const STATUS_LINE_MAX = 300;

function overflowLine(root, fsLike) {
  return overflowSummaryLine(pendingOverflowNames(join(root, MEMORY_OVERFLOW_DIR), fsLike)) || null;
}

const fmt = (n) => n.toLocaleString("en-US");

/**
 * #13: MEMORY.md holds more than SessionStart injects. The numbers come from injectMemory — the
 * function the banner itself uses — so this report cannot disagree with the injection. One line;
 * the storage-budget fact is a suffix, never a second line. It never writes: any trim stays with
 * the owner (--enforce, under boundedWrite's lock).
 */
export function gameMemoryLine(root, fsLike = nodeFs) {
  let text;
  try {
    text = fsLike.readFileSync(join(root, GAME_MEMORY), "utf8");
  } catch {
    return null;
  }
  const injected = injectMemory(text, GAME_MEMORY);
  const notice = truncationNotice(GAME_MEMORY);
  const truncated = injected.endsWith(notice);
  const overStorage = text.length > MEMORY_BUDGET_CHARS;
  if (!truncated && !overStorage) return null;
  const kept = truncated ? injected.slice(0, -notice.length) : injected;
  const units = markdownUnits(text).filter((u) => u.text.trim() !== "");
  const lost = units.filter((u) => u.offset + u.text.trimEnd().length > kept.length).length;
  const storage = overStorage
    ? `; over the ${fmt(MEMORY_BUDGET_CHARS)}-char storage budget; trim it, or: node .playdreams/scripts/memory-write.mjs --enforce`
    : "; move detail into topic docs";
  return `[memory] ${GAME_MEMORY} ${fmt(text.length)} chars stored, ${fmt(kept.length)} injected — ${lost} of ${units.length} units not injected${storage}`;
}

export function memoryStatus(
  root = ".",
  { fsLike = nodeFs, env = process.env, homedir = osHomedir() } = {},
) {
  const lines = [];
  const active = [];
  const add = (id, line) => {
    if (!line) return;
    lines.push(line);
    active.push(id);
  };
  add("overflow", overflowLine(root, fsLike));
  add("projection", gameMemoryLine(root, fsLike));
  let auto = null;
  try {
    auto = autoMemoryStatus({ root, env, homedir, fsLike });
  } catch {
    auto = null; // never block the banner
  }
  add("auto-memory", auto?.line ?? null);
  return { lines, active, autoMemoryState: auto?.state ?? null, autoMemoryPct: auto?.pct ?? null };
}

export function memoryWarnings(root = ".", { record = false, ...opts } = {}) {
  const s = memoryStatus(root, opts);
  if (record && s.active.length) {
    try {
      const data = {
        active: s.active,
        autoMemoryState: s.autoMemoryState,
        autoMemoryPct: s.autoMemoryPct,
      };
      appendEvent("memory-status", data, { root });
    } catch {
      /* telemetry never blocks the banner */
    }
  }
  return s.lines;
}
