import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  assetUrl,
  feedback,
  fmtStamp,
  genPrompt,
  genStamp,
  inContext,
  mdToHtml,
  renderBlocks,
  rvButton,
  sendButton,
  splitHeadline,
} from "./companion-blocks.mjs";
import { COMPANION_DIR } from "./decision-companion.mjs";
import { decisionTableWarnings } from "./lib/companion-decision-table.mjs";
import { esc } from "./render-options-html.mjs";

// Companion REVIEW SESSIONS — the primary authoring surface (Companion v2 Phase A).
// An agent no longer "writes a page"; it opens a session to answer ONE question:
//   docs/companion/sessions/<id>.session.json
//   { id, mode, agent, title, question, status?, context?[<=2], options?[], previous?,
//     current?, play?, questions?[], rationale?, recommendation?, blocks? }
// Modes: visual-choice (2-3 image options, Choose buttons), revision-review
// (previous vs current compare), design-question / playtest (question blocks,
// playtest adds the embedded build), reference (plain block page — the old model).
// Sessions COMPILE onto the existing block renderer + reply channel: every control
// is a standard .review container, so the client JS and replies.events are
// unchanged (additive `anchor` field aside). Replies with ref "ask" are QUESTIONS
// to the agent; agent answers/acks live in agent.events (decision-companion.mjs).

export const MODES = [
  "visual-choice",
  "revision-review",
  "design-question",
  "playtest",
  "reference",
];
export const SOURCE_TYPES = [
  "godot-capture",
  "generated-concept",
  "mockup",
  "paintover",
  "reference",
  "production-asset",
];

function sessionsDir(dir) {
  return join(dir, "sessions");
}

// All sessions (unsorted). Missing dir -> []. Each session gets an `updatedAt`
// (the file's mtime, ISO) — sessions have no central writer to stamp, so the file's
// modification time is the best "generated/updated" signal for recency + display.
export function listSessions(dir = COMPANION_DIR) {
  const d = sessionsDir(dir);
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((f) => f.endsWith(".session.json"))
    .map((f) => {
      const p = join(d, f);
      const s = JSON.parse(readFileSync(p, "utf8"));
      if (!s.updatedAt) {
        try {
          s.updatedAt = statSync(p).mtime.toISOString();
        } catch {
          /* keep undefined */
        }
      }
      return s;
    });
}

// Lean density guard (build-time console warnings, never failures).
export function validateSession(s) {
  const w = [];
  const at = `session ${s.id ?? "?"}`;
  if (!MODES.includes(s.mode)) w.push(`${at}: unknown mode "${s.mode}"`);
  if ((s.question ?? "").length > 140)
    w.push(`${at}: question over 140 chars — one short question per session`);
  const opts = s.options ?? [];
  if (opts.length > 3)
    w.push(
      `${at}: ${opts.length} options — max 3 for a decision; more belongs in a moodboard gallery`,
    );
  for (const o of opts) {
    if ((o.label ?? "").split(/\s+/).length > 6)
      w.push(`${at}: option "${o.id}" label over 6 words`);
    if (["visual-choice", "revision-review"].includes(s.mode) && !o.image)
      w.push(`${at}: option "${o.id}" has no image — game screens must be real raster assets`);
    if (o.image && !SOURCE_TYPES.includes(o.sourceType))
      w.push(
        `${at}: option "${o.id}" missing sourceType (${SOURCE_TYPES.join("|")}) — concept art must not pass as an implemented screen`,
      );
  }
  for (const b of s.blocks ?? [])
    if (b?.type === "decision-table") w.push(...decisionTableWarnings(b, `${at} decision-table`));
  return w;
}

const scopeOf = (s) => `session:${s.id}`;

// Inbox status: done if the latest agent ack is newer than the latest human
// reply; agent-working if the human replied and the agent hasn't responded
// since; else whatever the author set (default awaiting-review).
export function deriveStatus(s, replies = [], agentEvents = []) {
  const scope = scopeOf(s);
  const rel = replies.filter((r) => r.scope === scope);
  const ev = agentEvents.filter((e) => e.scope === scope);
  const last = (rows) => (rows.length ? rows[rows.length - 1].ts : "");
  const acks = ev.filter((e) => e.type === "ack");
  if (acks.length && last(acks) >= last(rel)) return "done";
  if (rel.length && last(rel) > last(ev)) return "agent-working";
  return s.status ?? "awaiting-review";
}

export const STATUS_LABEL = {
  "awaiting-review": "NEEDS YOUR ATTENTION",
  "agent-working": "AGENT WORKING — your feedback is in their inbox",
  done: "DONE",
};

// --- internal renderers -------------------------------------------------------

function control(scope, ref, buttons, placeholder = "comment…") {
  const btns = buttons.map(([v, label]) => rvButton(v, label)).join("");
  return `<div class="review" data-scope="${esc(scope)}" data-ref="${esc(ref)}">${btns}<textarea class="cm" rows="2" placeholder="${esc(placeholder)}"></textarea>${sendButton()}</div>`;
}

function srcBadge(sourceType) {
  return sourceType
    ? `<span class="src-badge st-${esc(sourceType)}">${esc(sourceType)}</span>`
    : "";
}

// Numbered pin dots for replies anchored to this ref (rendered at build time, so
// past feedback is visible exactly where the human pointed).
function pinsFor(ref, rel) {
  const anchored = rel.filter((r) => r.ref === ref && r.anchor && Number.isFinite(r.anchor.x));
  return anchored
    .map(
      (r, i) =>
        `<span class="pin" style="left:${(r.anchor.x * 100).toFixed(1)}%;top:${(r.anchor.y * 100).toFixed(1)}%">${i + 1}</span>`,
    )
    .join("");
}

function optionFigure(s, opt, rel) {
  const scope = scopeOf(s);
  const img = opt.image
    ? `<span class="pinwrap"><img class="opt-img pin-target" src="${assetUrl(opt.image)}" alt="${esc(opt.label ?? opt.id)}" />${pinsFor(opt.id, rel)}</span>`
    : `<div class="opt-missing">no image</div>`;
  // `context` = a screenshot of the target screen with this asset placed (how it
  // will look in-game); `prompt` = the generation prompt for this candidate.
  return `<figure class="option">
${img}
${inContext(opt.context, opt.contextLabel)}
<figcaption><span class="opt-tag">${esc(opt.id?.toUpperCase?.() ?? "")}</span><b class="opt-label">${esc(opt.label ?? "")}</b>${srcBadge(opt.sourceType)}${genStamp(opt.generatedAt)}</figcaption>
${genPrompt(opt.prompt)}
${control(scope, opt.id, [["choose", `Choose ${opt.label ?? opt.id}`]], "pin a spot on the image, then comment…")}
${feedback(opt.id, rel)}
</figure>`;
}

function qaThread(s, rel, ev) {
  const scope = scopeOf(s);
  const qs = rel.filter((r) => r.ref === "ask" && r.comment);
  const answers = ev.filter((e) => e.type === "answer");
  const items = [
    ...qs.map((r) => `<li class="q-h">You: ${esc(r.comment)}</li>`),
    ...answers.map(
      (e) => `<li class="q-a">${esc(s.agent ?? "agent")}: ${esc(e.message ?? "")}</li>`,
    ),
  ].join("");
  const thread = items ? `<ol class="qa">${items}</ol>` : "";
  return `${thread}${control(scope, "ask", [], `Ask ${s.agent ?? "the agent"} about this…`)}`;
}

// Session JSON (+ feedback so far) -> the page's inner HTML. Pure.
export function renderSessionBody(s, { replies = [], agentEvents = [] } = {}) {
  const scope = scopeOf(s);
  const rel = replies.filter((r) => r.scope === scope);
  const ev = agentEvents.filter((e) => e.scope === scope);
  const status = deriveStatus(s, replies, agentEvents);

  const ack = ev.filter((e) => e.type === "ack").at(-1);
  const ackBanner = ack
    ? `<p class="ack">✓ ${esc(ack.message ?? "Applied")}${ack.appliedIn ? ` — see <b>${esc(ack.appliedIn)}</b>` : ""}</p>`
    : "";
  const context = (s.context ?? [])
    .slice(0, 2)
    .map((c) => `<li>${esc(c)}</li>`)
    .join("");

  let body = "";
  if (s.mode === "visual-choice") {
    const opts = (s.options ?? []).map((o) => optionFigure(s, o, rel)).join("\n");
    body = `<div class="options o-${(s.options ?? []).length}">${opts}</div>
${control(scope, "neither", [["neither", "Neither works"]], "what's missing?")}`;
  } else if (s.mode === "revision-review") {
    body = renderBlocks(
      [
        {
          type: "compare",
          mode: s.compare ?? "slider",
          a: s.previous,
          b: s.current,
          labelA: "previous",
          labelB: "current",
          ref: s.id,
        },
      ],
      scope,
    );
  } else if (s.mode === "design-question" || s.mode === "playtest") {
    const play =
      s.mode === "playtest" && s.play?.src
        ? renderBlocks([{ type: "play", ...s.play, review: false }], scope)
        : "";
    body =
      play +
      renderBlocks(
        (s.questions ?? []).map((q) => ({ type: "question", ...q })),
        scope,
      );
  } else {
    body = renderBlocks(s.blocks ?? [], scope); // reference mode = the old page model
  }

  const rationale = s.rationale
    ? `<details class="why"><summary>Why these options?</summary>${mdToHtml(s.rationale)}</details>`
    : "";
  const rec = s.recommendation
    ? `<details class="rec"><summary>${esc(s.agent ?? "Agent")}'s recommendation — open after you choose</summary>${mdToHtml(s.recommendation)}</details>`
    : "";

  // Slide mentality: a SHORT glanceable title; a SHORT big question. Any descriptive
  // overflow from either becomes a full-contrast lead/detail paragraph (decision
  // text the human must read is never a paragraph-length heading or muted).
  const t = splitHeadline(s.title ?? s.id);
  const titleLead = t.rest ? `<p class="lead">${esc(t.rest)}</p>` : "";
  const q = splitHeadline(s.question ?? "", { maxChars: 96, maxWords: 16 });
  const bigQ = q.head ? `<p class="big-q">${esc(q.head)}</p>` : "";
  const qDetail = q.rest ? `<p class="q-detail">${esc(q.rest)}</p>` : "";

  return `<header class="page-head s-head">
<a class="back" href="index.html">← Companion</a>
<p class="status st-${esc(status)}">${esc(STATUS_LABEL[status] ?? status)}</p>
<h1>${esc(t.head)}</h1>
${titleLead}
${s.updatedAt ? `<p class="updated">updated ${fmtStamp(s.updatedAt)}</p>` : ""}
${bigQ}
${qDetail}
${context ? `<ul class="ctx">${context}</ul>` : ""}
${ackBanner}
</header>
<main class="stage">
${body}
${rationale}
${rec}
${qaThread(s, rel, ev)}
</main>`;
}
