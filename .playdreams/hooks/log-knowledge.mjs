// PostToolUse(Read|Edit|Write|…) hook: count REAL knowledge consumption.
//
// The harness ships a lot of prose an agent is supposed to read, and until now nothing said which
// of it is load-bearing. Registration is not liveness: a doc that exists, is listed in a persona
// and is never opened teaches nobody. This hook records the two facts that separate the cases:
//   • a SUCCESSFUL read of a knowledge file (an attempt is not a read — PostToolUse is the only
//     hook point that sees the tool RESULT, so it is the only one that can tell them apart), and
//   • reuse-after-change: a knowledge file was edited, and later read again. That second signal is
//     the only one that says an EDIT helped rather than just happened.
// ADVISORY, always: nothing here archives, warns, blocks or gates on a count.
//
// COST — this fires on `Read`, the most frequent tool there is, and a hook process costs ~0.5s on
// Windows. So: ONE hook file, node builtins only at the top level, the classifier (a pure
// string-matching module) is the very first thing consulted, and every heavier import —
// telemetry.mjs and its env/scope-state reads — happens ONLY after a path has classified as
// knowledge. No child processes.
// Contract: NEVER blocks or fails the session — exit 0 always.

import nodeFs from "node:fs";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import {
  classifyGameCodePath,
  classifyKnowledgePath,
  GAME_CODE_EXTS,
  KNOWLEDGE_RULES,
} from "../scripts/knowledge-paths.mjs";

// THE TOOL SETS ARE THE SETTINGS WIRING. A hook `if` filter is a permission rule, so it names a
// TOOL as well as a path — `Edit(docs/**)` never fires for a `Write`. Every tool listed here must
// therefore get its own `if` entry in .claude/settings.json (derived by `knowledgeHookFilters`
// below and asserted against the shipped file by the test), and a tool NOT listed here must not be
// wired. The notebook tools are deliberately absent from both sides: a `.ipynb` is neither a
// knowledge path (every knowledge file the harness ships is `.md`) nor game code, so wiring them
// would only multiply the spawn filters.
export const KNOWLEDGE_READ_TOOLS = new Set(["Read"]);
export const KNOWLEDGE_CHANGE_TOOLS = new Set(["Edit", "Write", "MultiEdit"]);
// A `Write` (never an `Edit`) of a game-code file: the closest decidable signal for "this system
// was authored here, not cloned from a recipe". It rides in the SAME row family so it inherits
// the ctx stamping and the collection toggle; `event:"authored"` keeps it out of the read/change
// tallies. Only a CHANGE tool ever reaches this test, so `Read` — the hot path — is untouched.
export const GAME_CODE_AUTHOR_TOOLS = new Set(["Write"]);

// The `if` path patterns, derived from the same rule table the classifier uses: one per knowledge
// root, one per game-code extension. A settings pattern that stops covering a knowledge root
// produces zero data and no error, so it is never hand-maintained.
export const KNOWLEDGE_IF_PATHS = KNOWLEDGE_RULES.map(
  (r) => r.exact ?? `${r.dir.replace("/*/", "/**/")}/**`,
);
export const GAME_CODE_IF_PATHS = GAME_CODE_EXTS.map((e) => `**/*${e}`);
// SKILL LOADS BY FILE (Phase 2.4). A GDS workflow is loaded by reading its SKILL.md
// (`_bmad/**/<gds-name>/SKILL.md`), not through the Skill tool, so the Skill row never sees it. A
// Read of any skill entry file also writes one `tool-run` row (via:"skill", loadedBy:"file"), once
// per session and skill. The skill roots above are already wired; `_bmad` gets this one Read-only
// filter. Same hook process, no new matcher entry.
export const SKILL_FILE_IF_PATHS = ["_bmad/**/SKILL.md"];

/** The exact `if` filter set .claude/settings.json must carry, per PostToolUse group. */
export function knowledgeHookFilters() {
  const cross = (tools, paths) => [...tools].flatMap((t) => paths.map((p) => `${t}(${p})`));
  return {
    read: cross(KNOWLEDGE_READ_TOOLS, [...KNOWLEDGE_IF_PATHS, ...SKILL_FILE_IF_PATHS]),
    change: cross(KNOWLEDGE_CHANGE_TOOLS, KNOWLEDGE_IF_PATHS),
    authored: cross(GAME_CODE_AUTHOR_TOOLS, GAME_CODE_IF_PATHS),
  };
}

// Was the read a real read? PostToolUse normally only fires on success, so the DEFAULT is true and
// this looks for positive evidence of failure — an error envelope, or the runtime's tool-error
// marker in the returned text. A false negative would undercount reads; a false POSITIVE would
// credit a doc nobody actually got, which is the error that matters here.
export function readSucceeded(resp) {
  if (resp == null) return true;
  if (typeof resp === "string") return !resp.includes("<tool_use_error>");
  if (resp.isError === true || resp.error != null) return false;
  if (Array.isArray(resp.content))
    return !resp.content.some((c) => String(c?.text ?? "").includes("<tool_use_error>"));
  return true;
}

/**
 * One telemetry record from a PostToolUse payload, or null when the tool is out of scope or the
 * file is not knowledge. `root` is the tree paths are classified against (the payload's `cwd`).
 */
export function eventFromHookInput(hook, root = "") {
  const tool = hook?.tool_name;
  const isRead = KNOWLEDGE_READ_TOOLS.has(tool);
  if (!isRead && !KNOWLEDGE_CHANGE_TOOLS.has(tool)) return null;
  const file = hook?.tool_input?.file_path;
  if (typeof file !== "string" || !file) return null;
  const hit = classifyKnowledgePath(file, root);
  if (!hit) {
    if (!GAME_CODE_AUTHOR_TOOLS.has(tool)) return null;
    const code = classifyGameCodePath(file, root);
    if (!code) return null;
    return {
      event: "authored",
      path: code.rel,
      docKind: "game-code",
      ok: true,
      session: hook.session_id ?? "",
    };
  }
  // `tool_response` is the field Claude Code sends; `tool_result` is accepted defensively so a
  // runtime that names it differently degrades to "recorded", never to a crash.
  const resp = hook.tool_response ?? hook.tool_result;
  return {
    event: isRead ? "read" : "change",
    path: hit.rel,
    // NOT `kind` — appendEvent spreads this object over `{ts, kind:"knowledge", ctx}`,
    // so a `kind` here would silently overwrite the telemetry kind and hide every row.
    docKind: hit.kind,
    // A change has no partial state worth recording — the edit either happened or the tool call
    // failed and PostToolUse never ran.
    ok: isRead ? readSucceeded(resp) : true,
    session: hook.session_id ?? "",
  };
}

const SKILL_FILE_RE =
  /(?:^|\/)(?:\.claude\/skills|\.playdreams\/skills|\.playdreams\/project-skills|_bmad(?:\/[^/]+)*)\/([A-Za-z0-9_.-]{1,80})\/SKILL\.md$/i;

/** A successful Read of a skill's SKILL.md -> its tool-run fields, or null. Never the file text. */
export function skillLoadFromHookInput(hook) {
  if (!KNOWLEDGE_READ_TOOLS.has(hook?.tool_name)) return null;
  const file = String(hook?.tool_input?.file_path ?? "").replaceAll("\\", "/");
  const m = SKILL_FILE_RE.exec(file);
  if (!m || !readSucceeded(hook.tool_response ?? hook.tool_result)) return null;
  return {
    via: "skill",
    name: m[1],
    outcome: "ok",
    loadedBy: "file",
    session: hook.session_id ?? "",
  };
}

/** Whether this session already logged a run of skill `name` (one invocation per session). */
export function skillRunInSession(name, session, logPath, { fsLike = nodeFs } = {}) {
  if (!session) return false;
  const needles = [`"name":${JSON.stringify(name)}`, `"session":${JSON.stringify(session)}`];
  for (const line of tailOf(logPath, fsLike, TAIL_BYTES).split("\n")) {
    if (!line.includes('"kind":"tool-run"') || !needles.every((n) => line.includes(n))) continue;
    try {
      const e = JSON.parse(line);
      if (e.via === "skill" && e.name === name && e.session === session) return true;
    } catch {
      /* a torn first line */
    }
  }
  return false;
}

function tailOf(logPath, fs, tailBytes) {
  try {
    const size = fs.statSync(logPath).size;
    const start = Math.max(0, size - tailBytes);
    const fd = fs.openSync(logPath, "r");
    try {
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      return buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

// How much of the log tail to scan for a prior change. Reuse-after-change is a recent-history
// question, and an unbounded read on the hottest tool in the harness is not worth an older answer.
const TAIL_BYTES = 256 * 1024;

/**
 * The ts of the most recent recorded CHANGE to `path`, or null. Deliberately STATELESS — it reads
 * the tail of the same append-only log rather than maintaining a second index that could drift
 * out of agreement with it.
 */
export function lastChangeAt(path, logPath, { fsLike = nodeFs, tailBytes = TAIL_BYTES } = {}) {
  const fs = fsLike;
  let text = "";
  try {
    const size = fs.statSync(logPath).size;
    const start = Math.max(0, size - tailBytes);
    const fd = fs.openSync(logPath, "r");
    try {
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null; // no log yet, or unreadable — "no known change", never an error
  }
  const needle = `"path":${JSON.stringify(path)}`;
  let latest = null;
  for (const line of text.split("\n")) {
    // Cheap substring prefilter first: only the handful of candidate lines are ever parsed.
    if (!line.includes('"event":"change"') || !line.includes(needle)) continue;
    try {
      const e = JSON.parse(line);
      if (e.kind === "knowledge" && e.event === "change" && e.path === path)
        if (!latest || String(e.ts) > latest) latest = String(e.ts);
    } catch {
      /* a torn tail line is normal — the first line of the window is usually partial */
    }
  }
  return latest;
}

/** Stamp reuse-after-change onto a SUCCESSFUL read whose path has a recorded prior change. */
export function withReuse(event, logPath, opts = {}) {
  if (event?.event !== "read" || !event.ok) return event;
  const changedAt = lastChangeAt(event.path, logPath, opts);
  return changedAt ? { ...event, reuseAfterChange: true, changedAt } : event;
}

if (isEntrypoint(import.meta.url)) {
  try {
    const { readStdinJson } = await import("./hook-io.mjs");
    const hook = await readStdinJson();
    // Everything below this line only runs for a knowledge path — the early exit IS the cost model.
    const { HARNESS_ROOT, TELEMETRY_LOG } = await import("../scripts/paths.mjs");
    const root = typeof hook?.cwd === "string" && hook.cwd ? hook.cwd : HARNESS_ROOT;
    const base = eventFromHookInput(hook, root);
    const skill = skillLoadFromHookInput(hook);
    if (skill) {
      const nodePath = await import("node:path");
      if (!skillRunInSession(skill.name, skill.session, nodePath.join(root, TELEMETRY_LOG))) {
        const { appendEvent } = await import("../scripts/telemetry.mjs");
        const { roleRevOf } = await import("../scripts/lib/row-stamp.mjs");
        appendEvent("tool-run", { ...skill, roleRev: roleRevOf(hook.agent_type) }, { root });
      }
    }
    if (base) {
      const nodePath = await import("node:path");
      const { appendEvent } = await import("../scripts/telemetry.mjs");
      appendEvent("knowledge", withReuse(base, nodePath.join(root, TELEMETRY_LOG)), { root });
    }
  } catch {
    /* never block the session */
  }
  process.exit(0);
}
