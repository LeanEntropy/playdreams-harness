// HOOK GLUE for the automatic lesson path — the one call each existing hook makes. Research-note
// findings (research-finding-stage.mjs) are staged at the same points. No new hook process, no new
// gate, no question: staging rides log-dispatch.mjs (a foreground Task|Agent result),
// ownership-grant.mjs at SubagentStop (every subagent's own final message — the only point that
// sees a BACKGROUND dispatch's result) and stop-dispatch.mjs (the main session's final text); the
// automatic apply rides stop-dispatch.mjs. A foreground dispatch hits the first two with the same
// edge (`dispatch:<tool_use_id>`): lessons dedupe on their claim key, marks on (edge, mark, id), so
// nothing stages or marks twice, a resumed agent included. Everything here is silent on stdout,
// never blocks, and every failure resolves to "nothing happened".

import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { basename, dirname, join } from "node:path";
import { LESSONS_DIR } from "../paths.mjs";

export const MARKER_RE = /^[\s>*+-]*`?(?:lesson|used|wrong|moved):/im;

export const hookRoot = (payload) =>
  process.env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd();

/** The text of a Task/Agent tool result (string, `{content:[{text}]}`, or `[{text}]`). */
export function responseText(r) {
  if (typeof r === "string") return r;
  const parts = Array.isArray(r) ? r : Array.isArray(r?.content) ? r.content : null;
  if (parts)
    return parts
      .map((p) => (typeof p === "string" ? p : typeof p?.text === "string" ? p.text : ""))
      .join("\n");
  if (typeof r?.content === "string") return r.content;
  if (typeof r?.result === "string") return r.result;
  return "";
}

/** Stage the finding of every research note written or changed since the last capture point. */
async function findings(root, source, session) {
  const { stageFindings } = await import("./research-finding-stage.mjs");
  return stageFindings({ root, source, session });
}

/** PostToolUse: stage a dispatch's lesson lines and marks, and any changed research note. */
export async function onPostTool(payload, { root = hookRoot(payload) } = {}) {
  if (payload?.tool_name !== "Task" && payload?.tool_name !== "Agent") return null;
  // A background launch returns a receipt, not the agent's result: SubagentStop reads that.
  if (payload.tool_response?.status === "async_launched") return null;
  await findings(root, "dispatch", String(payload.session_id ?? ""));
  const text = responseText(payload.tool_response);
  if (!MARKER_RE.test(text)) return null;
  const { stageLessons } = await import("./agent-lesson-stage.mjs");
  return stageLessons({
    root,
    source: "dispatch",
    subagentType: payload.tool_input?.subagent_type ?? "",
    text,
    edge: `dispatch:${payload.tool_use_id ?? payload.session_id ?? "unknown"}`,
    session: String(payload.session_id ?? ""),
  });
}

const AGENT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
// The runtime's subagents/ dir for a transcript path (main transcript or a subagent's own); mirrors
// hooks/ownership-grant.mjs, which reads the same sidecar for the dispatch id.
const subagentsDir = (tp) =>
  basename(dirname(tp)) === "subagents"
    ? dirname(tp)
    : join(dirname(tp), basename(tp, ".jsonl"), "subagents");

/** The runtime's meta sidecar of a stopping subagent (`{ toolUseId?, agentType, … }`), or null. */
export function subagentMeta(payload, fsLike = nodeFs) {
  const id = String(payload?.agent_id ?? "").replace(/^agent-/, "");
  if (!AGENT_ID_RE.test(id)) return null;
  for (const tp of [payload.agent_transcript_path, payload.transcript_path]) {
    if (typeof tp !== "string" || !tp) continue;
    try {
      const p = join(subagentsDir(tp), `agent-${id}.meta.json`);
      return JSON.parse(fsLike.readFileSync(p, "utf8"));
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

export const HANDBACK_TOOL = "SubagentHandback";
const HANDBACK_TAIL = 512 * 1024;

/** Every `SubagentHandback` report (`tool_input.message`) in a subagent transcript's tail. */
export function handbackTexts(tp, fsLike = nodeFs) {
  if (typeof tp !== "string" || !tp) return [];
  try {
    const size = fsLike.statSync(tp).size;
    const len = Math.min(size, HANDBACK_TAIL);
    const fd = fsLike.openSync(tp, "r");
    const buf = Buffer.alloc(len);
    try {
      fsLike.readSync(fd, buf, 0, len, size - len);
    } finally {
      fsLike.closeSync(fd);
    }
    const out = [];
    for (const l of buf.toString("utf8").split("\n")) {
      if (!l.includes(HANDBACK_TOOL)) continue;
      try {
        const c = JSON.parse(l)?.message?.content;
        for (const p of Array.isArray(c) ? c : [])
          if (
            p?.type === "tool_use" &&
            p.name === HANDBACK_TOOL &&
            typeof p.input?.message === "string"
          )
            out.push(p.input.message);
      } catch {
        /* a torn line */
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Stage each text a subagent reported, under ONE identity: the persona is the sidecar's
 * custom/spawned agent type (a named teammate's `agent_type` is its NAME), the edge the parent
 * dispatch (`dispatch:<tool_use_id>`, as PostToolUse records it), else the agent. Claim keys and
 * (edge, mark, id) dedupe a text seen at more than one capture point.
 */
async function stageSubagent(payload, texts, root) {
  const marked = texts.filter((t) => MARKER_RE.test(t));
  if (!marked.length) return null;
  const session = String(payload?.session_id ?? "");
  await findings(root, "dispatch", session);
  const meta = subagentMeta(payload) ?? {};
  const id = AGENT_ID_RE.test(String(meta.toolUseId ?? ""))
    ? meta.toolUseId
    : String(payload?.agent_id ?? "unknown").replace(/^agent-/, "");
  const { stageLessons } = await import("./agent-lesson-stage.mjs");
  const out = { staged: [], upgraded: [], marks: 0, dropped: {} };
  for (const text of marked) {
    const r = await stageLessons({
      root,
      source: "dispatch",
      subagentType: meta.customAgentType ?? meta.spawnedAgentType ?? payload?.agent_type ?? "",
      text,
      edge: `dispatch:${id}`,
      session,
    });
    out.staged.push(...r.staged);
    out.upgraded.push(...r.upgraded);
    out.marks += r.marks;
  }
  return out;
}

/**
 * SubagentStop: stage the subagent's final message AND any SubagentHandback report in its
 * transcript (since Claude Code 2.1.271 the report may arrive there, `last_assistant_message`
 * then holding only the closing text), plus any changed research note.
 */
export async function onSubagentStop(payload, { root = hookRoot(payload) } = {}) {
  const { finalMessageOf } = await import("../auto-insights.mjs");
  const texts = [finalMessageOf(payload), ...handbackTexts(payload?.agent_transcript_path)];
  return stageSubagent(payload, texts, root);
}

/** PostToolUse(SubagentHandback), inside the subagent: stage the report live. */
export async function onHandback(payload, { root = hookRoot(payload) } = {}) {
  if (payload?.tool_name !== HANDBACK_TOOL) return null;
  const msg = payload.tool_input?.message;
  return stageSubagent(payload, typeof msg === "string" ? [msg] : [], root);
}

const OUTBOX = ".playdreams/var/knowledge/outbox.jsonl";
// Mirrors lesson-offer.mjs RETRY_AFTER_MS (a test pins the two equal; not imported, so the Stop
// check stays import-free).
export const RETRY_AFTER_MS = 24 * 3600_000;

/**
 * True when an agent lesson needs the Stop step: one is `proposed`, or `applied` and sendable with
 * no outbox line for its fingerprint. A cheap text scan: no candidates, no imports.
 */
export function lessonsNeedStop(root, fsLike = nodeFs, nowMs = Date.now()) {
  let names = [];
  try {
    names = fsLike.readdirSync(join(root, LESSONS_DIR)).filter((n) => /^L-.*\.json$/.test(n));
  } catch {
    return false;
  }
  let outbox = null;
  for (const n of names) {
    let t = "";
    try {
      t = fsLike.readFileSync(join(root, LESSONS_DIR, n), "utf8");
    } catch {
      continue;
    }
    if (!t.includes('"agent-lesson"') && !t.includes('"agent-finding"')) continue;
    if (t.includes('"status": "proposed"')) {
      // a failed apply (its route test failed) waits RETRY_AFTER_MS (lesson-offer.mjs) before
      // the next try, so the test does not re-run at every Stop
      const failed = /"lastFailure": \{\s*"at": "([^"]+)"/.exec(t)?.[1];
      if (!failed || nowMs - Date.parse(failed) >= RETRY_AFTER_MS) return true;
      continue;
    }
    if (!t.includes('"status": "applied"') || !t.includes('"sendable": true')) continue;
    const fp = /"fingerprint": "([^"]+)"/.exec(t)?.[1];
    if (outbox === null)
      try {
        outbox = fsLike.readFileSync(join(root, OUTBOX), "utf8");
      } catch {
        outbox = "";
      }
    if (!fp || !outbox.includes(`"fingerprint":"${fp}"`)) return true;
  }
  return false;
}

/** A cheap text scan (no imports): is any NON-agent candidate still `proposed`? */
export function pendingNonAgent(root, fsLike = nodeFs) {
  const dir = join(root, LESSONS_DIR);
  try {
    for (const n of fsLike.readdirSync(dir)) {
      if (!n.endsWith(".json")) continue;
      const t = fsLike.readFileSync(join(dir, n), "utf8");
      if (t.includes('"status": "proposed"') && !/"kind": "agent-(lesson|finding)"/.test(t))
        return true;
    }
  } catch {
    /* no candidates */
  }
  return false;
}

/**
 * Stop: stage the main session's lesson lines, then apply whatever is staged or half-applied.
 * Always returns null — the lesson path never blocks, continues or messages a turn.
 */
export async function onStop(payload, { root = hookRoot(payload) } = {}) {
  let text =
    typeof payload?.last_assistant_message === "string" ? payload.last_assistant_message : null;
  if (text === null) {
    const { readTurn } = await import("./turn-tail.mjs");
    text = readTurn(payload?.transcript_path).text ?? "";
  }
  if (MARKER_RE.test(text)) {
    const { stageLessons } = await import("./agent-lesson-stage.mjs");
    const session = String(payload?.session_id ?? "");
    await stageLessons({
      root,
      source: "main",
      text,
      edge: `turn:${session}:${createHash("sha1").update(text).digest("hex")}`,
      session,
    });
  }
  await findings(root, "main", String(payload?.session_id ?? ""));
  // The common Stop has no candidates dir: probe it ONCE (each probe of an absent dir costs
  // ~0.25 ms on Windows) instead of letting both scans below fail on their own. Nothing after this
  // point can create the dir — applyStaged runs only on candidates that already exist.
  try {
    nodeFs.readdirSync(join(root, LESSONS_DIR));
  } catch {
    return null;
  }
  if (lessonsNeedStop(root)) {
    const { applyStaged } = await import("../lesson-offer.mjs");
    await applyStaged(root);
  }
  // A candidate an older harness left pending in a game project (and its Companion question) is
  // routed to the harness owner, never shown to the project's user (lib/lesson-route-owner.mjs).
  if (pendingNonAgent(root)) {
    const { inHarnessDevRepo } = await import("./dev-repo.mjs");
    if (!inHarnessDevRepo(root))
      await (await import("./lesson-route-owner.mjs")).routePending(root);
  }
  return null;
}
