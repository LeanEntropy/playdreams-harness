// The Owner controls in the Settings tools (owner request 2026-12-17). studio_settings_get shows
// `owner` (owner-settings.mjs describe: the fix budget with its source, the template scan, the open
// review rejections). studio_settings_set takes, alone in its call:
//   fixBudget.default          value: a whole number LOWER than the default in effect
//   fixBudget.feature.<id>     value: a whole number LOWER than that feature's budget in effect
// and applies it at once (a tighter limit, like a lower spend limit). A raise, a clear, the template
// scan skip and a review rejection clear are the OWNER's: refused 403 OWNER_ONLY, naming the Studio
// Settings Owner controls and the .env keys (the page's own route needs the page key, which no tool
// holds).
import { describeOwnerSettings, lowerFixBudget, OWNER_ONLY_TEXT } from "../owner-settings.mjs";

export const FIX_DEFAULT_KEY = "fixBudget.default";
const FIX_FEATURE = /^fixBudget\.feature\.([A-Za-z0-9_-]{1,128})$/;
const OWNER_KEY = /^(fixBudget\.|templateScan\b|reviewRejection\b)/;
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const OTHER_FIELDS = ["usd", "off", "add", "remove", "reset"];

/** studio_settings_get's `owner` part. */
export const ownerView = (home) => describeOwnerSettings(home);

/** The owner-control change the list names, or undefined when it names none. */
export function ownerChange(changes) {
  const c = (changes ?? []).find((x) => OWNER_KEY.test(String(x?.key ?? "")));
  if (!c) return undefined;
  const lowerable = c.key === FIX_DEFAULT_KEY || FIX_FEATURE.test(c.key);
  if (!lowerable) throw fail(403, "OWNER_ONLY", OWNER_ONLY_TEXT);
  if (c.value === undefined || OTHER_FIELDS.some((k) => c[k] !== undefined) || changes.length > 1)
    throw fail(400, "BAD_ARGS", `${c.key}, alone in its call, takes value (a lower whole number)`);
  if (c.value === "" || c.value === null) throw fail(403, "OWNER_ONLY", OWNER_ONLY_TEXT);
  return { feature: FIX_FEATURE.exec(c.key)?.[1] ?? null, value: c.value, key: c.key };
}

/** Applies the lower (or refuses) and answers as studio_settings_set does. */
export function applyOwner(home, changes, deps, view) {
  const c = ownerChange(changes);
  const v = lowerFixBudget(home, c);
  // The value written; a PLAYDREAMS_FIX_BUDGET in the owner's .env still wins over the default.
  const applied = c.feature ? v.fixBudget.feature?.override : v.fixBudget.default.studio;
  return { ok: true, applied: { [c.key]: applied }, requested: null, settings: view(deps) };
}
