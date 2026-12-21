import { bDecisionTable } from "./lib/companion-decision-table.mjs";
import { COMPANION_DIR } from "./paths.mjs";
import { esc } from "./render-options-html.mjs";

// The Companion PAGE renderer: a small, fixed set of styled "blocks" -> clean,
// consistent HTML, all governed by one owned stylesheet (assets/companion.css).
// Agents author pages as DATA (a list of blocks); they never hand-write HTML.
// This module is PURE (blocks -> string) and unit-tested. The block vocabulary
// is deliberately tiny (the research's load-bearing set):
//   prose · art-version · compare · gallery · media · diagram
// Reviewability (approve / request-changes / comment) CROSS-CUTS every
// art-bearing item rather than being its own block -- it's the write-back
// surface the local server consumes. Opt out with `review:false` on a block.

// Generated page HTML lives at <COMPANION_DIR>/<slug>.html; asset refs in blocks are
// PROJECT-RELATIVE (e.g. "art/hero.png"), so a page must climb back out of the served
// companion dir before resolving them. DERIVED from COMPANION_DIR's own depth — never
// a hardcoded literal: this was "../../" for the old docs/companion/ location and every
// asset 404'd the day the site moved one level deeper. Move the dir again and this
// follows automatically (companion-blocks.test.mjs round-trips the derivation).
export const ASSET_PREFIX = "../".repeat(
  COMPANION_DIR.replaceAll("\\", "/")
    .split("/")
    .filter((seg) => seg && seg !== ".").length,
);
const PREFIX = ASSET_PREFIX;

export function assetUrl(ref) {
  const s = String(ref ?? "");
  if (/^(https?:|data:|blob:|\/)/i.test(s)) return esc(s);
  return esc(PREFIX + s.replace(/^\.?\//, ""));
}

// Only allow safe link targets (block javascript:, data:text/html, etc).
function safeHref(u) {
  const s = String(u ?? "").trim();
  if (/^(https?:|mailto:|#|\/|\.\.?\/)/i.test(s) || /^[\w./-]+$/.test(s)) return esc(s);
  return "#";
}

// --- icons + review buttons (one source, used by pages, rounds, sessions) -----
// Line-icon paths (24x24, currentColor stroke) matching the design language.
const ICONS = {
  check: "M5 12.5l4.5 4.5L19 7",
  x: "M6 6l12 12M18 6 6 18",
  send: "M22 2 11 13 M22 2l-7 20-4-9-9-4 20-7z",
  menu: "M3 6h18M3 12h18M3 18h18",
  sun: "M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4",
  moon: "M21 12.8A8.5 8.5 0 1 1 11.2 3a6.5 6.5 0 0 0 9.8 9.8z",
  play: "M7 5l12 7-12 7z",
};
export function icon(name) {
  const d = ICONS[name];
  return d
    ? `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`
    : "";
}
// approve-like verdicts get a check, reject-like get an x, neutral options none.
// (a compare CHOICE records verdict "choose:<label>", so match the choose prefix too.)
function verdictIcon(v) {
  if (/^choose/i.test(v) || /^(approve|keep|pick)$/i.test(v)) return icon("check");
  if (/^(changes|reject|neither)$/i.test(v)) return icon("x");
  return "";
}
export function rvButton(v, label) {
  return `<button class="rv" data-v="${esc(v)}" type="button">${verdictIcon(String(v))}${esc(label)}</button>`;
}
export function sendButton() {
  return `<button class="send" type="button">${icon("send")}send</button><span class="sent" aria-live="polite"></span>`;
}

// --- tiny markdown (inline + block constructs). Minimal, but document-capable:
// headings, ordered/unordered lists, GFM pipe tables, blockquotes, rules, code
// fences, and inline images. Tables were the load-bearing gap for design docs. ---
function inline(s) {
  let out = esc(s);
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  // image BEFORE link (image syntax is "!" + link syntax); src goes through assetUrl
  out = out.replace(
    /!\[([^\]]*)\]\(([^)]+)\)/g,
    (_m, a, u) => `<img src="${assetUrl(u)}" alt="${a}" loading="lazy" />`,
  );
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, t, u) => `<a href="${safeHref(u)}">${t}</a>`);
  return out;
}

// A GFM table separator row: cells of dashes with optional colons, pipe-delimited.
const isTableSep = (line) =>
  typeof line === "string" &&
  line.includes("-") &&
  /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(line);

function tableCells(line) {
  const s = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return s.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim());
}

function alignOf(sepCell) {
  const l = sepCell.startsWith(":"),
    r = sepCell.endsWith(":");
  return l && r ? "center" : r ? "right" : l ? "left" : "";
}

export function mdToHtml(src) {
  let lines = String(src ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  // strip a leading YAML frontmatter block (design docs) — first line "---" .. next "---"
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
    if (end > 0) lines = lines.slice(end + 1);
  }
  const html = [];
  let list = null; // "ul" | "ol" while inside a list
  let fence = null; // code-fence buffer
  const closeList = () => {
    if (list) {
      html.push(`</${list}>`);
      list = null;
    }
  };
  const cellTag = (tag, txt, align) =>
    `<${tag}${align ? ` style="text-align:${align}"` : ""}>${inline(txt)}</${tag}>`;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (fence !== null) {
      if (/^```/.test(raw)) {
        html.push(`<pre><code>${esc(fence.join("\n"))}</code></pre>`);
        fence = null;
      } else fence.push(raw);
      continue;
    }
    if (/^```/.test(raw)) {
      closeList();
      fence = [];
      continue;
    }

    // GFM table: a header row followed by a separator row
    if (raw.includes("|") && isTableSep(lines[i + 1])) {
      closeList();
      const aligns = tableCells(lines[i + 1]).map(alignOf);
      const head = tableCells(raw)
        .map((c, j) => cellTag("th", c, aligns[j]))
        .join("");
      const body = [];
      let k = i + 2;
      for (; k < lines.length && lines[k].includes("|") && lines[k].trim() !== ""; k++) {
        body.push(
          `<tr>${tableCells(lines[k])
            .map((c, j) => cellTag("td", c, aligns[j]))
            .join("")}</tr>`,
        );
      }
      html.push(`<table><thead><tr>${head}</tr></thead><tbody>${body.join("")}</tbody></table>`);
      i = k - 1;
      continue;
    }

    const h = raw.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      closeList();
      html.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
      continue;
    }

    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(raw)) {
      closeList();
      html.push("<hr />");
      continue;
    }

    const bq = raw.match(/^\s*>\s?(.*)$/);
    if (bq) {
      closeList();
      const quote = [inline(bq[1])];
      while (i + 1 < lines.length && /^\s*>\s?/.test(lines[i + 1])) {
        i++;
        quote.push(inline(lines[i].replace(/^\s*>\s?/, "")));
      }
      html.push(`<blockquote>${quote.join("<br>")}</blockquote>`);
      continue;
    }

    const ol = raw.match(/^\s*\d+\.\s+(.*)$/);
    if (ol) {
      if (list !== "ol") {
        closeList();
        list = "ol";
        html.push("<ol>");
      }
      html.push(`<li>${inline(ol[1])}</li>`);
      continue;
    }
    const ul = raw.match(/^\s*[-*]\s+(.*)$/);
    if (ul) {
      if (list !== "ul") {
        closeList();
        list = "ul";
        html.push("<ul>");
      }
      html.push(`<li>${inline(ul[1])}</li>`);
      continue;
    }

    if (raw.trim() === "") {
      closeList();
      continue;
    }
    closeList();
    html.push(`<p>${inline(raw)}</p>`);
  }
  if (fence !== null) html.push(`<pre><code>${esc(fence.join("\n"))}</code></pre>`);
  closeList();
  return html.join("\n");
}

// The cross-cutting write-back control. `ref` is the stable id the reply log
// keys on (an image path or explicit id); `scope` is the page slug / round.
function reviewControl(scope, ref) {
  if (!ref) return "";
  return `<div class="review" data-scope="${esc(scope)}" data-ref="${esc(ref)}">
  ${rvButton("approve", "approve")}
  ${rvButton("changes", "request changes")}
  <textarea class="cm" rows="2" placeholder="comment…"></textarea>
  ${sendButton()}
</div>`;
}

// Pick-one control for a compare block: per-side Choose buttons (+ neither) so the reply records
// WHICH side won (verdict "choose:<label>"), not an ambiguous single approve/reject. Reuses the same
// .review write-back JS as reviewControl.
function choiceControl(scope, ref, labelA, labelB) {
  if (!ref) return "";
  return `<div class="review choice" data-scope="${esc(scope)}" data-ref="${esc(ref)}">
  ${rvButton(`choose:${labelA}`, `Choose ${labelA}`)}
  ${rvButton(`choose:${labelB}`, `Choose ${labelB}`)}
  ${rvButton("neither", "neither")}
  <textarea class="cm" rows="2" placeholder="comment…"></textarea>
  ${sendButton()}
</div>`;
}

function img(ref, alt, cls = "media-img") {
  return `<img class="${cls}" src="${assetUrl(ref)}" alt="${esc(alt ?? "")}" loading="lazy" />`;
}

function cap(text) {
  return text ? `<figcaption>${inline(String(text))}</figcaption>` : "";
}

// Split a title/headline into a SHORT glanceable head + the descriptive REST,
// so a page reads like a presentation slide (a few-word title, the paragraph in
// the body). Pure + unit-tested. Returns { head, rest }: `head` is always short
// (≤ maxChars / maxWords, or a clean sentence boundary that fits the window),
// `rest` is the leftover prose (empty when the input was already short). Authors
// who paste a paragraph as a title still get a slide-style page — enforced here,
// not left to author discipline.
export function splitHeadline(raw, { maxChars = 56, maxWords = 9 } = {}) {
  const full = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!full) return { head: "", rest: "" };
  if (full.length <= maxChars && full.split(" ").length <= maxWords)
    return { head: full, rest: "" };
  // 1) Prefer a natural sentence/clause boundary that fits the window (no ellipsis).
  const window = full.slice(0, maxChars + 16);
  const sent = window.match(/^(.{12,}?[.!?:])(\s|$)/);
  if (sent) {
    const head = sent[1].replace(/[\s:]+$/, "").trim();
    return { head, rest: full.slice(sent[1].length).trim() };
  }
  // 2) Else hard word-cap with an ellipsis.
  const words = full.split(" ");
  const kept = [];
  for (const w of words) {
    const next = kept.length ? kept.join(" ").length + 1 + w.length : w.length;
    if (kept.length && (next > maxChars || kept.length >= maxWords)) break;
    kept.push(w);
  }
  // A single oversize token (no spaces to break on) still gets char-capped.
  let headRaw = kept.join(" ");
  if (headRaw.length > maxChars) headRaw = headRaw.slice(0, maxChars).trimEnd();
  return {
    head: headRaw.replace(/[\s.,;:—–-]+$/, "") + "…",
    rest: full.slice(headRaw.length).trim(),
  };
}

// Convenience: just the short head (for sidebar/index/card titles where the rest
// has nowhere to go — the full text stays available on the detail page).
export const headline = (raw, opts) => splitHeadline(raw, opts).head;

// Fold long text: show the first `limit` chars, hide the rest in a <details>
// (collapsed by default). Used for human comments AND generation prompts that
// run long. Returns ESCAPED HTML; safe to drop inside a block element (never <p>,
// since it may contain <details>).
export function fold(text, limit = 300) {
  const s = String(text ?? "");
  if (s.length <= limit) return esc(s);
  return `${esc(s.slice(0, limit))}<details class="more"><summary>… more</summary>${esc(s.slice(limit))}</details>`;
}

// Format an ISO timestamp to "YYYY-MM-DD HH:MM" (date + time). Empty -> "".
export function fmtStamp(ts) {
  const s = String(ts ?? "");
  return s ? esc(s.slice(0, 16).replace("T", " ")) : "";
}

// "generated <date time>" stamp for an asset (when it was produced). Empty -> "".
export function genStamp(ts) {
  const s = fmtStamp(ts);
  return s ? `<span class="gen-at">generated ${s}</span>` : "";
}

// The human's replies for one item (ref), in their OWN container (a distinct
// tinted box, below the asset): a numbered list (number matches the on-image pin
// when anchored), an optional verdict pill, the comment (folded if long), and the
// reply's date+time. Empty -> "".
export function feedback(ref, replies = []) {
  const rows = (replies ?? []).filter((r) => r.ref === ref && (r.verdict || r.comment));
  if (!rows.length) return "";
  const items = rows
    .map((r, i) => {
      const n = r.anchor && Number.isFinite(r.anchor.x) ? `<b class="pin-n">${i + 1}</b> ` : "";
      const v = r.verdict ? `<span class="pill">${esc(r.verdict)}</span> ` : "";
      const t = r.ts ? `<time class="fb-at">${fmtStamp(r.ts)}</time>` : "";
      return `<li><span class="fb-c">${n}${v}${fold(r.comment ?? "")}</span>${t}</li>`;
    })
    .join("");
  return `<div class="fb-wrap"><div class="fb-h">comments</div><ol class="fb">${items}</ol></div>`;
}

// The generation prompt that produced a candidate, in its OWN foldable container
// (collapsed by default — click "prompt" to expand the full text). Empty -> "".
export function genPrompt(prompt) {
  const s = String(prompt ?? "").trim();
  return s
    ? `<details class="gen-prompt"><summary>prompt</summary><div class="gp-body">${esc(s)}</div></details>`
    : "";
}

// An "in context" preview: a screenshot of the screen (gameplay/menu) the asset
// is meant to appear on, with the candidate placed there, so the human sees how
// it'll look eventually. `ref` is a project-relative image path. Empty -> "".
export function inContext(ref, label) {
  if (!ref) return "";
  return `<figure class="in-context">${img(ref, label ?? "in context", "ctx-img")}<figcaption>in context${label ? ": " + esc(label) : ""}</figcaption></figure>`;
}

// --- block renderers ---------------------------------------------------------
function bProse(b) {
  return `<div class="block prose">${mdToHtml(b.md ?? b.text ?? "")}</div>`;
}

// A full document on a forced HIGH-CONTRAST "paper" surface: dark ink on a light
// page, its OWN colors (tables, code, quotes), independent of the Companion theme —
// so a design doc reads cleanly whether the site is dark or the warm session palette.
// Same markdown as prose (headings, tables, lists, images/gifs, quotes, code).
function bDocument(b) {
  return `<article class="block document">${mdToHtml(b.md ?? b.text ?? "")}</article>`;
}

function bArtVersion(b, scope) {
  const ref = b.ref ?? b.img;
  const badge =
    b.version != null
      ? `<span class="ver">v${esc(b.version)}${b.current ? ' <b class="cur">current</b>' : ""}</span>`
      : b.current
        ? '<span class="ver"><b class="cur">current</b></span>'
        : "";
  const history =
    Array.isArray(b.history) && b.history.length
      ? `<details class="history"><summary>${b.history.length} earlier</summary><div class="hgrid">${b.history
          .map(
            (h) =>
              `<figure>${img(h.img ?? h.ref, h.note, "thumb")}${cap(h.note ? `v${h.version ?? "?"} — ${h.note}` : `v${h.version ?? "?"}`)}</figure>`,
          )
          .join("")}</div></details>`
      : "";
  return `<figure class="block art">${img(b.img, b.caption, "art-img")}
  <figcaption><span class="oid">${inline(b.caption ?? "")}</span>${badge}${genStamp(b.generatedAt)}</figcaption>
  ${history}${b.review === false ? "" : reviewControl(scope, ref)}</figure>`;
}

function bCompare(b, scope) {
  const mode = b.mode === "slider" ? "slider" : "sbs";
  const labelA = b.labelA ?? "A",
    labelB = b.labelB ?? "B";
  const a = `<div class="c-a"><span class="lab">${esc(labelA)}</span>${img(b.a, b.labelA, "c-img")}</div>`;
  const bb = `<div class="c-b"><span class="lab">${esc(labelB)}</span>${img(b.b, b.labelB, "c-img")}</div>`;
  const inner =
    mode === "slider"
      ? `<div class="cmp ${mode}">${a}${bb}<input class="c-range" type="range" min="0" max="100" value="50" aria-label="compare" /></div>`
      : `<div class="cmp ${mode}">${a}${bb}</div>`;
  const ref = b.ref ?? b.b ?? b.a;
  // `choose:true` -> pick-one (Choose A / Choose B / neither); otherwise the plain approve/reject.
  const control =
    b.review === false
      ? ""
      : b.choose
        ? choiceControl(scope, ref, labelA, labelB)
        : reviewControl(scope, ref);
  return `<figure class="block compare">${inner}${cap(b.caption)}${control}</figure>`;
}

function bGallery(b, scope) {
  const cols = Number.isFinite(b.cols) ? b.cols : 3;
  const items = (b.items ?? [])
    .map((it) => {
      const ref = it.ref ?? it.img;
      return `<figure class="g-item">${img(it.img, it.caption, "g-img")}${cap(it.caption)}${genStamp(it.generatedAt)}${
        b.review === false ? "" : reviewControl(scope, ref)
      }</figure>`;
    })
    .join("\n");
  return `<div class="block gallery" style="--cols:${esc(cols)}">${items}</div>`;
}

function bMedia(b, scope) {
  const src = b.src ?? b.img;
  const isVideo = /\.(mp4|webm|mov|m4v)$/i.test(String(src));
  const media = isVideo
    ? `<video class="media-vid" src="${assetUrl(src)}"${b.poster ? ` poster="${assetUrl(b.poster)}"` : ""} controls${b.loop ? " loop" : ""}${b.autoplay ? " autoplay muted playsinline" : ""}></video>`
    : img(src, b.caption, "media-img"); // gif / animated svg / apng just play
  const ref = b.ref ?? src;
  return `<figure class="block media">${media}${cap(b.caption)}${genStamp(b.generatedAt)}${b.review === false ? "" : reviewControl(scope, ref)}</figure>`;
}

function bDiagram(b) {
  // Pre-rendered SVG / image is the offline-first default. `mermaid` text, if
  // given without a rendered ref, degrades to a labelled code block (no 2.9MB
  // client lib shipped); agents are expected to pre-render diagrams to SVG.
  let body;
  if (b.svg)
    body = `<img class="dia" src="${assetUrl(b.svg)}" alt="${esc(b.caption ?? "diagram")}" loading="lazy" />`;
  else if (b.img) body = img(b.img, b.caption, "dia");
  else if (b.mermaid)
    body = `<pre class="mermaid-src" data-note="pre-render to SVG"><code>${esc(b.mermaid)}</code></pre>`;
  else body = "";
  return `<figure class="block diagram">${body}${cap(b.caption)}</figure>`;
}

function bPlay(b, scope) {
  // Embedded playable build (Godot web export's index.html, project-relative —
  // e.g. "export/web/index.html"). Needs companion-serve.mjs (COOP/COEP headers
  // for SharedArrayBuffer + .wasm/.pck MIME); opened as a plain file:// the
  // engine can't boot, so the offline hint shows instead (body.offline).
  const src = b.src ?? "";
  const w = Number.isFinite(b.width) ? b.width : 960;
  const h = Number.isFinite(b.height) ? ` height="${esc(b.height)}"` : ""; // unsized → CSS 16:9
  const ref = b.ref ?? src;
  return `<figure class="block play">
<iframe class="play-frame" src="${assetUrl(src)}" width="${esc(w)}"${h} allow="autoplay; fullscreen; gamepad" loading="lazy"></iframe>
<p class="play-offline">offline — run \`node .playdreams/scripts/companion-serve.mjs\` to play this build in the page</p>
${cap(b.caption)}${b.review === false ? "" : reviewControl(scope, ref)}</figure>`;
}

function bQuestion(b, scope) {
  // Structured micro-survey for playtest/design rounds. kinds: "choice"
  // (options[], pick one), "scale" (1..max buttons, default 5), "text" (free
  // answer only). Posts through the SAME reply channel as review controls:
  // verdict = the picked answer, comment = the typed text, ref = the question
  // id — so replies.events needs no schema change and --unread just works.
  const ref = b.id ?? String(b.q ?? "q").slice(0, 60);
  const kind = b.kind ?? (Array.isArray(b.options) ? "choice" : "text");
  let opts = "";
  if (kind === "choice") {
    opts = (b.options ?? []).map((o) => rvButton(o, o)).join("\n");
  } else if (kind === "scale") {
    const max = Number.isFinite(b.max) ? b.max : 5;
    opts = Array.from({ length: max }, (_, i) => rvButton(i + 1, i + 1)).join("\n");
  }
  return `<div class="block question"><p class="q">${inline(String(b.q ?? ""))}</p>
<div class="review" data-scope="${esc(scope)}" data-ref="${esc(ref)}">
${opts}<textarea class="cm" rows="2" placeholder="${kind === "text" ? "your answer…" : "comment…"}"></textarea>
${sendButton()}</div></div>`;
}

const RENDERERS = {
  prose: bProse,
  document: bDocument,
  doc: bDocument,
  "art-version": bArtVersion,
  art: bArtVersion,
  compare: bCompare,
  gallery: bGallery,
  media: bMedia,
  diagram: bDiagram,
  play: bPlay,
  question: bQuestion,
  "decision-table": (b, scope) => bDecisionTable(b, scope, { rvButton, sendButton, inline }),
};

export function renderBlock(block, scope) {
  const fn = RENDERERS[block?.type];
  return fn
    ? fn(block, scope)
    : `<div class="block unknown">unknown block: ${esc(block?.type)}</div>`;
}

// Render a page's block list to the inner HTML of the main stage.
export function renderBlocks(blocks, scope = "") {
  return (Array.isArray(blocks) ? blocks : []).map((b) => renderBlock(b, scope)).join("\n");
}
