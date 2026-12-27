// Derivation for the "where you left off" note (handoff-note.mjs): every field the transcript tail,
// the `.git/HEAD` files and the scope ledger can settle. File reads only — no process spawn — because
// the PreCompact hook runs it. An absent signal leaves its field out, never a placeholder.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { proseLines } from "../../hooks/summary-extractive.mjs";
import { withoutWipPaths } from "../../hooks/transcript-anchors.mjs";
import { HARNESS_ROOT, SCOPE_STATE } from "../paths.mjs";

const NEXT_RE =
  /^\s*(?:[-*]\s+)?(?:\*\*)?next(?:\s+(?:step|action))?s?(?:\*\*)?\s*[:—-]\s*(?:\*\*)?\s*(.+)$/i;
const BLOCK_RE = /\b(?:blocked|blocker|blocking)\b/i;
const WORKTREE_RE = /(?:^|[\\/\s"'])((?:\.claude[\\/])?\.worktrees[\\/][A-Za-z0-9._-]+)/g;
const EDIT_RE = /^(?:Edit|Write|NotebookEdit)\((?:file_path|notebook_path): ([^,)]+)/;

export const clean = (s) =>
  String(s ?? "")
    .replace(/-->/g, "->")
    .replace(/\s+/g, " ")
    .trim();
const firstLine = (s) =>
  clean(
    String(s ?? "")
      .split("\n")
      .find((l) => l.trim()) ?? "",
  );

/** The branch checked out at `dir` (a repo or a worktree), read from its HEAD file — no git spawn. */
export function gitBranchAt(dir) {
  try {
    const dotGit = join(dir, ".git");
    if (!existsSync(dotGit)) return null;
    let gitDir = dotGit;
    const raw = readFileSync(dotGit, { encoding: "utf8", flag: "r" });
    if (raw.startsWith("gitdir:")) {
      const p = raw.slice(7).trim();
      gitDir = isAbsolute(p) ? p : resolve(dir, p);
    }
    return headName(readFileSync(join(gitDir, "HEAD"), "utf8"));
  } catch (e) {
    if (e.code !== "EISDIR") return null;
    try {
      return headName(readFileSync(join(dir, ".git", "HEAD"), "utf8"));
    } catch {
      return null;
    }
  }
}
function headName(head) {
  const h = head.trim();
  if (h.startsWith("ref: refs/heads/")) return h.slice(16);
  return /^[0-9a-f]{7,}$/.test(h) ? `detached ${h.slice(0, 8)}` : null;
}

function scopeState(scope) {
  if (!scope) return "";
  const parts = [scope.stage ? `stage=${scope.stage}` : ""];
  if ((scope.lane ?? "production") === "prototype") parts.push("prototype lane");
  else {
    const g = ["A_artDirection", "B_gdd", "C_readiness"].find(
      (k) => scope.gates?.[k]?.status === "pending",
    );
    if (g) parts.push(`gate ${g[0]} pending`);
  }
  return parts.filter(Boolean).join(", ");
}

function readScope(root) {
  try {
    return JSON.parse(readFileSync(join(root, SCOPE_STATE), "utf8"));
  } catch {
    return null;
  }
}

/** Short hash of the latest user message: what tells a typed field it has gone stale. */
export function lastUserKey(messages = []) {
  const u = [...messages].reverse().find((m) => m.role === "user");
  return u ? createHash("sha1").update(u.text).digest("hex").slice(0, 8) : null;
}

function wherePart(messages, root) {
  const lines = messages
    .filter((m) => m.role === "assistant")
    .flatMap((m) => [...(m.toolLines ?? []), ...m.text.split("\n")])
    .reverse();
  const trees = [];
  const files = [];
  for (const l of lines) {
    for (const m of l.matchAll(WORKTREE_RE)) {
      const rel = m[1].replace(/\\/g, "/");
      if (trees.length < 2 && !trees.includes(rel) && existsSync(join(root, rel))) trees.push(rel);
    }
    const e = EDIT_RE.exec(l.trim());
    const f = e && basename(e[1].trim());
    if (f && files.length < 3 && !files.includes(f)) files.push(f);
  }
  const branch = gitBranchAt(root);
  return [
    branch ? `branch ${branch}` : "",
    ...trees.map((t) => (gitBranchAt(join(root, t)) ? `${t} (${gitBranchAt(join(root, t))})` : t)),
    files.length ? `edited ${files.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

// WHICH user message starts a task. A long session moves through several tasks, so the goal is the
// LATEST one that does: not a reply ("yes", "go ahead", "fix these"), not runtime text the extractor
// left behind (notifications, tags, a continued-session summary), not pasted command output.
const ACK_RE =
  /^(?:yes|yep|yeah|ok(?:ay)?|sure|no|nope|proceed|go(?: ahead| on)?|continue|do it|fix (?:these|them|it|this|that)|thanks?|thank you|lgtm|approved?|sounds good|perfect|great|good|agreed|fine)\b/i;
const RUNTIME_RE =
  /^(?:<|\[|Caveat:|This session is being continued|Base directory for this skill)/;
const PASTED_RE =
  /^(?:\$ |> |PS [A-Z]:|at |Traceback|Error:|npm (?:ERR|WARN)|#{1,3} (?:pass|fail|tests)\b)/;
// A refinement of the current task ("Also keep it short") continues it rather than starting one.
const FOLLOWUP_RE = /^(?:also|and|plus|but|actually|btw|oh,? and|one more thing)\b/i;
const MIN_TASK_WORDS = 6;
export function startsTask(text) {
  const first = firstLine(text);
  if (!first || RUNTIME_RE.test(first) || PASTED_RE.test(first)) return false;
  if (FOLLOWUP_RE.test(first)) return false;
  const words = clean(text).split(" ").length;
  if (words < MIN_TASK_WORDS) return false;
  return !(ACK_RE.test(first) && words < 12);
}

/** Every field the transcript, git and the ledger can settle. Absent signal → absent field. */
export function deriveHandoff({ messages = [], root = HARNESS_ROOT, scope } = {}) {
  const users = messages.filter((m) => m.role === "user" && clean(m.text).length > 10);
  const lastUserAt = messages.findLastIndex((m) => m.role === "user");
  const turn = messages.slice(lastUserAt + 1).filter((m) => m.role === "assistant");
  const prose = turn.flatMap((m) => proseLines(m).map(clean)).filter(Boolean);
  const lastAsst = messages.findLast((m) => m.role === "assistant");
  const f = {};
  const task = users.findLast((m) => startsTask(m.text)) ?? users[0];
  if (task) f.goal = firstLine(task.text);
  const last = lastAsst ? clean(proseLines(lastAsst)[0] ?? "") : "";
  const st = scopeState(scope === undefined ? readScope(root) : scope);
  if (st || last) f.state = [st, last && `last: ${last}`].filter(Boolean).join(" · ");
  const next = [...prose]
    .reverse()
    .map((l) => NEXT_RE.exec(l)?.[1])
    .find(Boolean);
  if (next) f.next = clean(next);
  else if (users.length) f.next = `continue: ${firstLine(users[users.length - 1].text)}`;
  const tail = messages[messages.length - 1];
  const q = tail?.role === "assistant" ? clean(proseLines(tail).at(-1) ?? "") : "";
  if (q.endsWith("?")) f.waiting = q;
  const blocker = [...prose].reverse().find((l) => BLOCK_RE.test(l));
  if (blocker) f.blockers = blocker;
  const where = wherePart(messages, root);
  if (where) f.where = where;
  for (const k of Object.keys(f)) f[k] = withoutWipPaths(f[k]);
  return f;
}
