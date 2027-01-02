// What the owner sees of a value on the Keys page, computed on the SERVER (Keys plan 3.5): a shown
// non-secret key (env-catalogue SHOWN_VALUE_KEYS: paths, ports, switches) in full; every other key
// (secret, custom, URL kind, user names) as a fixed asterisk run plus its last 4 characters when the
// value has 12 or more, no tail below that. The run never tells the length; the tail is cut on code
// points. Pure. The result goes only to the page-key `display` body, never to a tool or the view.
import { shownValue } from "./env-catalogue.mjs";

export const MASK = "********";
export const SHORT_MASK = "************";
export const EMPTY = "(empty)";
const TAIL_FROM = 12;

/** The display text of `value` for `key`. */
export function displayOf(key, value) {
  if (typeof value !== "string" || value === "") return EMPTY;
  const full = shownValue(key, value);
  if (full !== undefined) return full;
  const points = [...value];
  return points.length >= TAIL_FROM ? `${MASK}${points.slice(-4).join("")}` : SHORT_MASK;
}
