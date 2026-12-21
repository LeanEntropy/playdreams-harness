import { fmtStamp } from "./companion-blocks.mjs";
import { esc } from "./render-options-html.mjs";

// The "Your feedback" page — the answer to "what have I told the agent that it
// hasn't acted on yet?". It renders the RESOLVED feedback set (resolveFeedback in
// decision-companion.mjs: amendments folded, withdrawn roots dropped) as a list of
// editable entries plus a persistent "add a note" composer. Every control rides
// the SAME `.review` client machinery (companion.js) + reply channel: an edit
// posts an `amends` row, a withdraw posts a `withdrawn` row, a note posts an
// `origin:"composer"` row — all through POST /api/reply. Pure (data -> string);
// render-companion-site.mjs wraps this body in the shared app shell.

// A human-legible label for a reply scope: "session:hud-7" -> "hud-7 · session".
function scopeLabel(scope) {
  const s = String(scope ?? "");
  const i = s.indexOf(":");
  if (i < 0) return s || "general";
  const kind = s.slice(0, i);
  const id = s.slice(i + 1);
  return id ? `${id} · ${kind}` : kind;
}

// One pending reply. With a stable `id` it is editable (textarea prefilled with
// the comment, an "update" that posts an amendment, a "withdraw" that drops it).
// A legacy no-id row has no amend handle, so it is read-only (supersede it by
// replying on the item itself).
function feedbackItem(r) {
  const verdict = r.verdict ? `<span class="pill">${esc(r.verdict)}</span>` : "";
  const when = r.ts ? `<time class="fb-at">${fmtStamp(r.ts)}</time>` : "";
  const meta = `<div class="fb-meta"><span class="fb-ref">${esc(r.ref ?? "")}</span>${verdict}${when}</div>`;
  if (!r.id) {
    return `<article class="fb-item readonly">
${meta}
<p class="fb-ro">${esc(r.comment ?? "")}</p>
<p class="fb-ro-note">read-only — reply on the item itself to change this</p>
</article>`;
  }
  const dv = r.verdict ? ` data-verdict="${esc(r.verdict)}"` : "";
  return `<article class="fb-item">
${meta}
<div class="review" data-scope="${esc(r.scope ?? "")}" data-ref="${esc(r.ref ?? "")}" data-amends="${esc(r.id)}"${dv}>
<textarea class="cm" rows="2" placeholder="edit your comment…">${esc(r.comment ?? "")}</textarea>
<button class="send" type="button">update</button><span class="sent" aria-live="polite"></span>
<button class="fb-withdraw" type="button">withdraw</button>
</div>
</article>`;
}

// The persistent composer — a note not tied to any reviewed item (scope "general",
// ref "note", origin "composer"). Rides the same `.review` send handler.
function composer() {
  return `<section class="fb-composer">
<h2 class="fb-h">Add a note</h2>
<div class="review" data-scope="general" data-ref="note" data-origin="composer">
<textarea class="cm" rows="2" placeholder="a note for the agent, not tied to any item…"></textarea>
<button class="send" type="button">send</button><span class="sent" aria-live="polite"></span>
</div>
</section>`;
}

// Count of pending (resolved, non-withdrawn) entries — the sidebar badge number.
export function pendingCount(resolved = []) {
  return (Array.isArray(resolved) ? resolved : []).length;
}

// Pure: the resolved feedback set -> the page's inner HTML (composer + pending
// entries grouped by scope). Callers pass resolveFeedback(readRepliesRaw(...)), so
// withdrawn roots are already gone and each amendment shows only its final content.
export function renderFeedbackBody(resolved = [], opts = {}) {
  const pending = Array.isArray(resolved) ? resolved : [];
  const groups = new Map(); // scope -> [entries] (first-appearance order)
  for (const r of pending) {
    const k = r.scope ?? "";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const sections = [...groups.entries()]
    .map(
      ([scope, rows]) =>
        `<section class="fb-group" data-scope="${esc(scope)}">
<h2 class="fb-group-h">${esc(scopeLabel(scope))}</h2>
${rows.map(feedbackItem).join("\n")}
</section>`,
    )
    .join("\n");
  const empty = pending.length
    ? ""
    : `<p class="sub fb-empty">No pending feedback — you're all caught up.</p>`;
  const updated = (opts.now ? opts.now() : new Date().toISOString()).slice(0, 16).replace("T", " ");
  return `<header class="stage-head"><h1 class="stage-title">Your feedback</h1><p class="sub">${pending.length} pending · updated ${esc(updated)}</p></header>
${composer()}
${empty}
${sections}`;
}
