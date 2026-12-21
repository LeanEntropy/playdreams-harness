// THE CORRECTION NUDGE — one Stop check (stop-dispatch.mjs). When a main-session turn saved a memory
// or insight entry that the shared domain classifier puts in art, design or growth, the point it
// saved is one the owning persona (Jen, Civi, Dani) should know. If the turn emitted no `lesson:`
// line, ONE advisory line names the exact grammar and the owner. ADVISORY: never a block, never a
// question to the user, never throws; once per entry per session, and only when the Stop can show
// it (a pending line waits for a later Stop). The same entries drive the owner-rule line: a rule
// saved only in memory never reaches the persona, so the line names owner-rule.mjs.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { MARKER_RE } from "./agent-lesson-line.mjs";
import { classifyDomain } from "./domain-classifier.mjs";
import { DOMAIN_OWNER } from "./domain-route.mjs";
import { personaIds } from "./roles.mjs";
import { displayNames } from "./roles-derive.mjs";
import { readTurn } from "./turn-tail.mjs";

export const SEEN_FILE = `${STATE_DIR}/correction-nudge-seen.json`;
const NAMES = displayNames(personaIds());
const TEXT_CAP = 4000;
// A memory entry: Claude Code's auto-memory dir, a project MEMORY.md, or the harness memory dir.
const MEMORY_PATH_RE = /(?:^|[\\/])(?:memory[\\/][^\\/]+\.md|MEMORY\.md)$/i;
const INSIGHT_CMD_RE = /harness-insights\.mjs/;
const LESSON_LINE_RE = /^[\s>*+-]*`?lesson:/im;

const hookRoot = (payload) => process.env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd();
const fp = (s) => createHash("sha1").update(s).digest("hex").slice(0, 16);

/** `[{ kind: "memory"|"insight", text, domain, owner, fp }]` — the turn's single-domain entries. */
export function correctionEntries(turn) {
  const raw = [
    ...(turn?.writeTexts ?? [])
      .filter((w) => MEMORY_PATH_RE.test(String(w.path)) && w.text)
      .map((w) => ({ kind: "memory", text: w.text })),
    ...(turn?.commands ?? [])
      .filter((c) => INSIGHT_CMD_RE.test(c))
      .map((c) => ({ kind: "insight", text: c })),
  ];
  const out = [];
  for (const e of raw) {
    const text = String(e.text).slice(0, TEXT_CAP);
    const c = classifyDomain(text);
    if (!c.domain) continue;
    out.push({ ...e, text, domain: c.domain, owner: DOMAIN_OWNER[c.domain], fp: fp(text) });
  }
  return out;
}

function readSeen(root, session, fsLike) {
  try {
    const j = JSON.parse(fsLike.readFileSync(join(root, SEEN_FILE), "utf8"));
    if (j?.session === session && Array.isArray(j.fps)) return j.fps;
  } catch {
    /* none yet */
  }
  return [];
}
function writeSeen(root, session, fps, fsLike) {
  const p = join(root, SEEN_FILE);
  fsLike.mkdirSync(dirname(p), { recursive: true });
  fsLike.writeFileSync(p, JSON.stringify({ session, fps: fps.slice(-200) }));
}

/** The advisory line for one owner. */
export function lessonAdvice(owner, kinds) {
  return `[lessons] This turn saved a ${kinds.join("/")} entry in ${NAMES[owner]}'s domain and emitted no \`lesson:\` line. If the point transfers to other games, end a message with \`lesson: [<kind> <kb-scope>] <one sentence, at most 300 chars>\` (kind rule|method|calibration|pitfall|benchmark; scope universal|family|genre; at most 3 per message) — code files it under ${NAMES[owner]}. Advisory.`;
}

const ROUTED_RE = (owner) => new RegExp(String.raw`owner-rule\.mjs[^\n]*--role\s+${owner}\b`);

/** The routing line: the rule must also reach the persona, who never reads orchestrator memory. */
export function routeAdvice(owner) {
  return `[owner-rule] ${NAMES[owner]} never reads orchestrator memory or insights at dispatch. If this entry is an owner rule or correction for this project, also run: node .playdreams/scripts/owner-rule.mjs --role ${owner} --rule "<the rule, one paragraph>" (an active owner constraint in .playdreams/var/${owner}/owner-constraints.json, replayed first in every ${NAMES[owner]} dispatch and never evicted). Advisory.`;
}

/** Stop: the advisory lines for this turn ("" when none, or when `canShow` is false). Never throws. */
export function onStopNudge(
  payload,
  { root = hookRoot(payload), canShow = true, turn, fsLike = nodeFs } = {},
) {
  try {
    if (!canShow) return "";
    const t = turn ?? readTurn(payload?.transcript_path, { fsLike });
    if (!t.ok) return "";
    const entries = correctionEntries(t);
    if (!entries.length) return "";
    const session = String(payload?.session_id ?? "");
    const seen = readSeen(root, session, fsLike);
    const fresh = entries.filter((e) => !seen.includes(e.fp));
    if (!fresh.length) return "";
    const last = payload?.last_assistant_message;
    const text = typeof last === "string" && last ? last : t.text;
    const lines = [];
    if (!(MARKER_RE.test(text) && LESSON_LINE_RE.test(text))) {
      const byOwner = new Map();
      for (const e of fresh)
        byOwner.set(e.owner, [...new Set([...(byOwner.get(e.owner) ?? []), e.kind])]);
      for (const [owner, kinds] of byOwner) lines.push(lessonAdvice(owner, kinds));
    }
    // Owner domain rules reach the owning agent: unless this turn already ran owner-rule.mjs for
    // that persona, name the command once per owner.
    const commands = (t.commands ?? []).join("\n");
    for (const owner of new Set(fresh.map((e) => e.owner)))
      if (!ROUTED_RE(owner).test(commands)) lines.push(routeAdvice(owner));
    writeSeen(root, session, [...seen, ...fresh.map((e) => e.fp)], fsLike);
    return lines.join("\n");
  } catch {
    return "";
  }
}
