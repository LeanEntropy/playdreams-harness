// The "gdscript rules" telemetry block (M6 plan, M6.7): what the write-time GDScript hook
// (hooks/validate-gdscript.mjs) decided, from its hookgate events (gate "gdscript-rules", action
// block|warn|pass|not-evaluated; `rules` on every evaluated write, `waived` when the write added a
// `# validate-allow:` on a security rule). Every evaluated write is logged, passes included, so the
// per-rule hit counts have a denominator. Pure over the events; telemetry-report.mjs --gdscript
// prints it. Central per-rule counts are a backlog item (the central payload has no `rules`).
import { table } from "../telemetry-report.mjs";

export const GATE = "gdscript-rules";
const UNRESOLVED = ":unresolved";

/** Counts over the gdscript-rules hookgate events. rules: Map id -> { writes, blocked, waived }. */
export function tallyGdscriptRules(events = []) {
  const t = {
    checked: 0,
    blocked: 0,
    warned: 0,
    passed: 0,
    notEvaluated: 0,
    unresolved: 0,
    waived: 0,
    rules: new Map(),
  };
  const row = (id) => {
    if (!t.rules.has(id)) t.rules.set(id, { writes: 0, blocked: 0, waived: 0 });
    return t.rules.get(id);
  };
  for (const e of events) {
    if (e?.kind !== "hookgate" || e.gate !== GATE) continue;
    if (e.action === "not-evaluated") {
      t.notEvaluated++;
      continue;
    }
    if (!["block", "warn", "pass"].includes(e.action)) continue;
    t.checked++;
    if (e.action === "block") t.blocked++;
    else if (e.action === "warn") t.warned++;
    else t.passed++;
    const ids = new Set(Array.isArray(e.rules) ? e.rules.map(String) : []);
    for (const id of ids) {
      if (id.endsWith(UNRESOLVED)) {
        t.unresolved++;
        continue;
      }
      const r = row(id);
      r.writes++;
      if (e.action === "block") r.blocked++;
    }
    const waived = new Set(Array.isArray(e.waived) ? e.waived.map(String) : []);
    if (waived.size) t.waived++;
    for (const id of waived) row(id).waived++;
  }
  return t;
}

export function renderGdscriptRules(events = []) {
  const t = tallyGdscriptRules(events);
  const head = "gdscript rules (write-time hook):";
  if (!t.checked && !t.notEvaluated)
    return `${head}\nno gdscript-rules events recorded — cannot tell 'no findings' from 'not instrumented in this tree'.`;
  const counts = table(
    ["measure", "n"],
    [
      ["writes checked", t.checked],
      ["blocked", t.blocked],
      ["warned", t.warned],
      ["passed", t.passed],
      ["waived", t.waived],
      ["unresolved class_name", t.unresolved],
      ["not evaluated", t.notEvaluated],
    ],
  );
  const rows = [...t.rules]
    .sort((a, b) => b[1].writes - a[1].writes || a[0].localeCompare(b[0]))
    .map(([id, r]) => [id, r.writes, r.blocked, r.waived]);
  const perRule = rows.length
    ? table(["rule", "writes", "blocked", "waived"], rows)
    : "(no rule fired on a changed line)";
  return `${head}\n${counts}\n\nhits per rule (writes with a finding on a changed line):\n${perRule}`;
}
