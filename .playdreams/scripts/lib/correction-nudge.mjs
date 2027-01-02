// THE CORRECTION NUDGE — one Stop check (stop-dispatch.mjs). When a main-session turn saved a memory
// or insight entry that the shared domain classifier puts in art, design or growth, the owning
// persona (Jen, Civi, Dani) never sees it there. ONE advisory line names the two places that reach
// them: a memory entry with the owner's words, or a standing rule. ADVISORY: never a block, never a
// question to the user, never throws; once per entry per session, and only when the Stop can show
// it (a pending line waits for a later Stop). It also shows an agent's objection to an owner's ruling.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { classifyDomain } from "./domain-classifier.mjs";
import { DOMAIN_OWNER } from "./domain-route.mjs";
import { takeObjections } from "./memory-objections.mjs";
import { personaIds } from "./roles.mjs";
import { displayNames } from "./roles-derive.mjs";
import { readTurn } from "./turn-tail.mjs";

export { lessonAdvice } from "./memory-frozen.mjs";

export const SEEN_FILE = `${STATE_DIR}/correction-nudge-seen.json`;
const NAMES = displayNames(personaIds());
const TEXT_CAP = 4000;
// A memory entry: a project MEMORY.md, or the harness memory dir.
const MEMORY_PATH_RE = /(?:^|[\\/])(?:memory[\\/][^\\/]+\.md|MEMORY\.md)$/i;
const INSIGHT_CMD_RE = /harness-insights\.mjs/;

const hookRoot = (payload) => process.env.HARNESS_PROJECT_DIR || payload?.cwd || process.cwd();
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

const ROUTED_RE = (owner) =>
  new RegExp(String.raw`(?:owner-rule|agent-memory)\.mjs[^\n]*--role\s+${owner}\b`);

/** The routing line: the point must also reach the persona, who never reads orchestrator memory. */
export function routeAdvice(owner) {
  const run = "node .playdreams/scripts";
  return `[owner-rule] ${NAMES[owner]} never sees orchestrator memory or insights. If this entry is the owner's word for this project, also run one of: ${run}/agent-memory.mjs add --role ${owner} --rule "<one sentence>" --for <subject,subject> --quote "<the owner's words>" (given when a task matches), or, for a rule that always holds, ${run}/owner-rule.mjs --role ${owner} --rule "<the rule, one paragraph>" (first in every ${NAMES[owner]} dispatch). Advisory.`;
}

/** Stop: the advisory lines for this turn ("" when none, or when `canShow` is false). Never throws. */
export function onStopNudge(payload, opts = {}) {
  if (opts.canShow === false) return "";
  let objections = [];
  try {
    objections = takeObjections(opts.root ?? hookRoot(payload));
  } catch {
    /* a busy file: a later Stop shows them */
  }
  return [corrections(payload, opts), ...objections].filter(Boolean).join("\n");
}

function corrections(payload, { root = hookRoot(payload), turn, fsLike = nodeFs }) {
  try {
    const t = turn ?? readTurn(payload?.transcript_path, { fsLike });
    if (!t.ok) return "";
    const entries = correctionEntries(t);
    if (!entries.length) return "";
    const session = String(payload?.session_id ?? "");
    const seen = readSeen(root, session, fsLike);
    const fresh = entries.filter((e) => !seen.includes(e.fp));
    if (!fresh.length) return "";
    const lines = [];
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
