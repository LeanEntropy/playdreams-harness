// Path autofill markup, pure (Keys plan 3.6, 4.2): the Detect button of a group with tool paths and
// the candidate picker inside a path key's editor. A candidate's path sits only in a data-pd-secret
// node (captures blank it), never in an attribute: a pick names its index. Detection proposes; the
// owner saves. Every server string goes through esc().
import { esc } from "./ss-common.js";

/** The groups whose path keys detection can fill. */
export const DETECT_GROUPS = Object.freeze(["engine", "tools"]);

/** The Detect button of a group (reruns detection for its path keys; never saves). */
export const detectButton = (groupId) =>
  `<div class="kp-detect"><button class="btn" type="button" data-action="env_settings" data-keys-detect="${esc(groupId)}">Detect tool paths</button><span class="kp-muted">Nothing is saved until you confirm.</span></div>`;

/**
 * The picker for one unset path key: one button per candidate (path, source, version), then
 * "Other path…". `pick` is the chosen index (-1 = typing one).
 */
export function renderPicker(key, candidates, pick) {
  if (!candidates?.length) return "";
  const rows = candidates
    .map((c, i) => {
      const meta = [c.source, c.version, c.matches ? "matches this project" : "", c.ok === false ? "too old" : ""].filter(Boolean).join(" · ");
      return `<li><button class="btn${i === pick ? " primary" : ""}" type="button" data-local="keys-pick" data-key="${esc(key)}" data-pick="${i}">Use</button> <code class="st-env-val" data-pd-secret>${esc(c.path)}</code> <span class="st-msg">${esc(meta)}</span></li>`;
    })
    .join("");
  const other = `<li><button class="btn${pick === -1 ? " primary" : ""}" type="button" data-local="keys-pick" data-key="${esc(key)}" data-pick="-1">Other path…</button></li>`;
  return `<ul class="kp-pick">${rows}${other}</ul>`;
}

/** The source line under a prefilled path editor: where the proposed path came from. */
export function sourceNote(candidates, pick) {
  const c = pick >= 0 ? candidates?.[pick] : null;
  return c ? `<p class="st-msg">Detected: ${esc(c.source)}${c.version ? ` (${esc(c.version)})` : ""}. Check it, then Save.</p>` : "";
}

/** A row's hint that detection found something for an unset key. */
export function foundNote(candidates) {
  const n = candidates?.length ?? 0;
  return n ? `<p class="st-msg">Detected on this machine: ${n} ${n === 1 ? "path" : "paths"}. Add it to pick.</p>` : "";
}
