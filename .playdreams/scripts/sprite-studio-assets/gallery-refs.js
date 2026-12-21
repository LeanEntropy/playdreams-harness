// References in the Gallery drawer (plan 2026-11-20 §6.9): every stored reference is a button that
// opens the full-size image in the shared lightbox (studio-lightbox.js, via data-full); a reference
// whose bytes are nowhere on this machine is a placeholder that says so; a details strip under each
// reference loads GET gallery/ref/<sha256>/info on first open. Markup is pure and escaped (paths,
// roles and labels are untrusted); wireRefInfo is the page's one listener.
import { apiFetch, esc } from "./ss-common.js";

const API = "/api/art-studio/gallery";
const SHA_RE = /^[0-9a-f]{64}$/;

function refFigure(r) {
  const role = esc(r?.role ?? "ref");
  const cap = `<div class="g-sub">${role}</div>${r?.lives ? `<div class="g-sub dim">${esc(r.lives)}</div>` : ""}`;
  const sha = SHA_RE.test(String(r?.sha256)) ? r.sha256 : null;
  if (!r?.exact || !sha)
    return `<figure class="g-ref"><div class="g-remote">remote ref, bytes not kept</div><div class="g-sub">${role}</div>${r?.url ? `<div class="g-sub g-url">${esc(r.url)}</div>` : ""}</figure>`;
  if (r.available === false)
    return `<figure class="g-ref g-ref-missing"><div class="g-remote" role="note">Reference not available on this machine</div>${cap}<div class="g-sub"><code>${sha.slice(0, 12)}</code>${r.path ? ` &middot; <code>${esc(r.path)}</code>` : ""}</div></figure>`;
  const url = `${API}/ref/${sha}`;
  const btn = `<button type="button" class="g-ref-btn checker" data-full="${url}" data-local="viewer" aria-label="Open the ${role} reference full size"><img alt="" data-src="${url}"></button>`;
  const info = `<details class="g-ref-info" data-ref-info="${sha}"><summary>Details</summary><div class="g-ref-meta"></div></details>`;
  return `<figure class="g-ref">${btn}${cap}${info}</figure>`;
}

/** The drawer's References block: one figure per ref. */
export function refsBlock(refs) {
  const list = Array.isArray(refs) ? refs : [];
  if (!list.length) return `<span class="dim">none</span>`;
  return `<div class="g-refs">${list.map(refFigure).join("")}</div>`;
}

const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const row = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;

/** The details strip for one ref from its info route answer. */
export function renderRefInfo(info) {
  const i = info ?? {};
  const used = Array.isArray(i.usedBy) && i.usedBy.length
    ? i.usedBy.map((u) => `<a href="#" class="g-link" data-art="${esc(u.artId)}">${esc(u.path ?? u.artId)}</a>${u.role ? ` <span class="dim">${esc(u.role)}</span>` : ""}`).join("<br>")
    : `<span class="dim">none</span>`;
  const dims = Number(i.w) && Number(i.h) ? `${Number(i.w)}&times;${Number(i.h)}` : `<span class="dim">unknown</span>`;
  return `<dl class="g-dl g-ref-dl">${row("sha256", `<code>${esc(i.sha256 ?? "")}</code>`)}${row("Size", Number.isFinite(i.bytes) ? kb(i.bytes) : `<span class="dim">not on this machine</span>`)}${row("Dimensions", dims)}${row("Type", esc(i.type ?? "unknown"))}${row("Lives", esc(i.label ?? i.lives ?? "unknown"))}${row("Committed", i.committed ? "yes" : "no")}${row("Used as a reference by", used)}</dl>`;
}

/** Load each details strip the first time it opens. */
export function wireRefInfo(scope, { fetch = apiFetch } = {}) {
  scope?.addEventListener(
    "toggle",
    (e) => {
      const d = e.target;
      if (!d?.open || !d.dataset?.refInfo || d.dataset.loaded) return;
      d.dataset.loaded = "1";
      const out = d.querySelector(".g-ref-meta");
      fetch(`gallery/ref/${encodeURIComponent(d.dataset.refInfo)}/info`).then(
        (info) => {
          out.innerHTML = renderRefInfo(info);
        },
        (err) => {
          d.dataset.loaded = "";
          out.innerHTML = `<p class="dim">Details could not be loaded (${esc(err?.message ?? "error")}). Close and open to retry.</p>`;
        },
      );
    },
    true, // toggle does not bubble: listen in the capture phase
  );
}
