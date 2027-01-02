// The Gallery's star (pure markup, no DOM): a toggle on every card with an artId and one in the
// detail head. Starred is an overlay: the card keeps its other badges and groups. Both carry
// data-action="art_star" (the chat's tool is art_star). ackStars / starsAcked remember the stars
// revision this page's own click produced, so the facets poll does not redraw the grid for it.
import { esc } from "./ss-common.js";

const STAR = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 1.5l1.9 4 4.4.5-3.3 3 .9 4.4L8 11.2l-3.9 2.2.9-4.4-3.3-3 4.4-.5z"/></svg>`;
const label = (on) => (on ? "Unstar" : "Star");

/** The card's star (a span: the card itself is a button). Worktree-only cards have no artId. */
export function starMark(it) {
  if (!it?.artId) return "";
  const on = it.starred === true;
  return `<span class="g-star${on ? " on" : ""}" role="button" tabindex="0" data-action="art_star" data-star="${esc(it.artId)}" aria-pressed="${on}" aria-label="${label(on)}" title="${label(on)}">${STAR}</span>`;
}

/** The detail head's star button. */
export function starButton(rec, starred) {
  if (!rec?.artId) return "";
  const on = starred === true;
  return `<button class="icon-btn g-star g-dstar${on ? " on" : ""}" type="button" data-action="art_star" data-star="${esc(rec.artId)}" aria-pressed="${on}" aria-label="${label(on)}" title="${label(on)}">${STAR}</button>`;
}

/** Paint every star of `artId` in `root` as on / off. */
export function paintStars(root, artId, on) {
  for (const el of root.querySelectorAll("[data-star]")) {
    if (el.dataset.star !== artId) continue;
    el.classList.toggle("on", on);
    el.setAttribute("aria-pressed", String(on));
    el.setAttribute("aria-label", label(on));
    el.title = label(on);
  }
}

let acked = null;
export const ackStars = (rev) => {
  acked = rev;
};
export const starsAcked = () => acked;
