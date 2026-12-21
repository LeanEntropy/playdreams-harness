// The parity checks (plan 2026-11-20 X0) over the manifest in studio-parity.mjs: how a registry
// entry's rules are read from its declaration, how they must match a page entry's, and every
// problem with one scan of the page (studio-parity-scan.mjs).
import { MODEL_ONLY } from "./action-model-only.mjs";
import { PAGE_ACTIONS } from "./studio-parity.mjs";
/** The rules a registry entry carries for the chat, from its declaration. */
export function toolRules(entry) {
  const props = Object.keys(entry?.schema?.properties ?? {});
  const out = new Set();
  if (entry.scope === "write") out.add("workdir");
  if (entry.destructive || props.some((p) => /^confirm(?!_ask_id)/.test(p))) out.add("confirm");
  if (props.includes("confirm_ask_id")) out.add("ownerAsk");
  if (entry.paid) out.add("approval");
  for (const r of entry.ownerRules ?? []) out.add(r);
  return out;
}

const OWNER_GATES = ["confirm", "approval", "ownerAsk", "budgetRequest"];
const CONFIRMS = ["confirm", "ownerAsk", "approval"];

/** Rule differences between one manifest entry and its tool. [] = they agree. */
export function ruleProblems(e, entry) {
  const t = toolRules(entry);
  const out = [];
  const has = (r) => e.rules.includes(r);
  if (has("editTarget") && !t.has("workdir"))
    out.push(`${e.id}: the page writes its edit target but ${entry.name} takes no workdir`);
  if (!has("editTarget") && entry.scope === "write" && entry.target === "checkout")
    out.push(`${e.id}: ${entry.name} writes a checkout but the page entry declares no editTarget`);
  if (has("pageKey") && !OWNER_GATES.some((r) => t.has(r)))
    out.push(
      `${e.id}: the page needs the artist's own click but ${entry.name} has no confirm, approval or owner ask`,
    );
  if (entry.destructive && !has("pageKey"))
    out.push(`${e.id}: ${entry.name} is destructive but the page entry declares no pageKey`);
  if (has("confirm") && !CONFIRMS.some((r) => t.has(r)))
    out.push(`${e.id}: the page confirms but ${entry.name} has no confirm argument or owner ask`);
  if (has("paid") !== Boolean(entry.paid))
    out.push(`${e.id}: paid on the page and on ${entry.name} differ`);
  return out;
}

/**
 * Every parity problem. scan: scanPage's answer; actions: the registry; settingsKeys: every key the
 * Settings page can change; settingKind(key) → a kind or null. [] = the chat can do it all.
 */
export function parityProblems({
  scan,
  actions,
  settingsKeys = [],
  settingKind = () => null,
  manifest = PAGE_ACTIONS,
}) {
  const out = [];
  const byName = new Map(actions.map((a) => [a.name, a]));
  const ids = new Set();
  for (const e of manifest) {
    if (ids.has(e.id)) out.push(`${e.id} is listed twice`);
    ids.add(e.id);
    if (!e.action && !e.route) out.push(`${e.id} names neither a data-action nor a route`);
    if (e.exempt) {
      if (e.tool) out.push(`${e.id} is exempt but names ${e.tool}`);
      if (String(e.exempt).length < 20) out.push(`${e.id} needs a reason to be exempt`);
      continue;
    }
    const entry = byName.get(e.tool);
    if (!entry) {
      out.push(`${e.id} maps to ${e.tool}, which the action registry does not have`);
      continue;
    }
    out.push(...ruleProblems(e, entry));
  }
  const byAction = new Map(manifest.filter((e) => e.action).map((e) => [e.action, e]));
  const byRoute = new Map(manifest.filter((e) => e.route).map((e) => [e.route, e]));
  for (const [v, at] of scan.actions)
    if (!byAction.has(v)) out.push(`data-action="${v}" (${at[0]}) has no PAGE_ACTIONS entry`);
  for (const w of scan.writes) {
    const e = byRoute.get(w.route);
    if (!e) {
      out.push(`${w.route} (${w.file}:${w.line}) has no PAGE_ACTIONS entry`);
      continue;
    }
    if (w.keyed && !e.rules.includes("pageKey"))
      out.push(`${w.route} sends the page key but its entry declares no pageKey`);
    if (w.confirm && !e.rules.includes("confirm"))
      out.push(`${w.route} sends a confirm but its entry declares no confirm`);
  }
  for (const u of scan.unresolved)
    out.push(`${u.file}:${u.line} writes to a route the scan cannot read (${u.arg})`);
  for (const c of scan.controls)
    if (!c.marked)
      out.push(`${c.file}:${c.line} <${c.tag}> carries neither data-action nor data-local`);
  const seenActions = new Set(scan.actions.keys());
  const seenRoutes = new Set(scan.writes.map((w) => w.route));
  for (const e of manifest) {
    if (e.action && !seenActions.has(e.action))
      out.push(`${e.id}: the page renders no data-action="${e.action}"`);
    if (e.route && !e.action && !seenRoutes.has(e.route))
      out.push(`${e.id}: the page sends no ${e.route}`);
  }
  for (const k of settingsKeys)
    if (!settingKind(k)) out.push(`Settings key ${k} has no studio_settings_set kind`);
  // A buttonless tool's MODEL_ONLY reason must not claim a page control the manifest maps to it.
  for (const e of manifest)
    if (e.tool && byName.get(e.tool)?.button === false && !MODEL_ONLY.has(e.tool))
      out.push(`${e.tool} is buttonless and not in MODEL_ONLY`);
  return out;
}
