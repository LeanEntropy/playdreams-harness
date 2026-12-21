// The Gallery's star toggle (gallery-star-view.js has the markup). One capture-phase click handler
// for the whole page, so a click on a card's star never opens the card. The write is
// POST gallery/star (the same request the chat's art_star sends); the page repaints in place —
// both stars of the image, the Starred chip's count, and (in the Starred group) the card leaves.
// A star set from chat (art_star) arrives as the host's live "art" event (studio-chat.js re-emits
// it as ss:art) and repaints the same way at once, with no wait on the facets poll.
import { ackStars, paintStars } from "./gallery-star-view.js";
import { apiFetch } from "./ss-common.js";

async function toggle(el) {
  const artId = el.dataset.star;
  const starred = el.getAttribute("aria-pressed") !== "true";
  paintStars(document, artId, starred); // at once: the click never waits on the host
  try {
    const r = await apiFetch("gallery/star", { method: "POST", body: { artId, starred } });
    applyStar({ ...r, artId, starred });
  } catch {
    paintStars(document, artId, !starred);
  }
}

/** Show one star change, from this page's click or from chat: { artId, starred, rev, count }. */
export function applyStar({ artId, starred, rev, count }) {
  ackStars(rev);
  paintStars(document, artId, starred);
  const chip = document.querySelector('.g-chip[data-category="starred"]');
  const n = chip?.querySelector(".n");
  if (n && Number.isInteger(count)) n.textContent = String(count);
  if (!chip?.classList.contains("on")) return;
  const tile = document.querySelector(`.g-tile[data-art="${CSS.escape(artId)}"]`);
  if (!starred) tile?.remove();
  // Starred from chat while the Starred group is open: redraw the list (gallery.js reloads on popstate).
  else if (!tile) window.dispatchEvent(new PopStateEvent("popstate"));
}

if (typeof window !== "undefined")
  window.addEventListener("ss:art", (e) => {
    if (e.detail?.kind === "star" && typeof e.detail.artId === "string") applyStar(e.detail);
  });
if (typeof document !== "undefined")
  document.addEventListener(
    "click",
    (e) => {
      const el = e.target.closest?.("[data-star]");
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      toggle(el);
    },
    true,
  );
