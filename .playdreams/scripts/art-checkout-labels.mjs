// Human label for a checkout in the unified Art Studio gallery (plan 2026-11-18 §12, "Labels").
// First that exists:
//   1. task   — the dispatch description of the agent owning an `agent-<id>` worktree, read from the
//               `agentId` the log-dispatch hook stores on its model-runs.jsonl row;
//   2. commit — the newest subject among the checkout's own commits (`log -1 <base>..<head>`);
//   3. null   — the page writes "Working copy" plus the change age.
// The primary working tree is always "Main project". A label is never a branch or folder name
// (binding rule 5): a candidate equal to one is dropped and the next source tried.
// `checkout` has the shape lib/art-project.mjs listCheckouts returns. No git when a task is found.

import * as nodeFs from "node:fs";
import { basename, join } from "node:path";
import { RUN_LOG } from "./paths.mjs";

const AGENT_ADMIN = /^agent-([A-Za-z0-9_-]{1,64})$/;
const NONE = Object.freeze({ label: null, source: null });

// Run-log index memo: one parse per (path, size, mtime) — the log only grows.
let taskMemo = { key: "", byAgent: new Map() };
// Commit subjects by `<from>..<head>`: immutable for a pair of commit ids.
const subjectMemo = new Map();

function tasksByAgent(path, fsLike) {
  let st;
  try {
    st = fsLike.statSync(path);
  } catch {
    return new Map();
  }
  const key = `${path}\0${st.size}\0${st.mtimeMs}`;
  if (taskMemo.key === key) return taskMemo.byAgent;
  const byAgent = new Map();
  let text = "";
  try {
    text = String(fsLike.readFileSync(path, "utf8"));
  } catch {
    return byAgent;
  }
  for (const line of text.split("\n")) {
    if (!line.includes('"agentId"')) continue;
    try {
      const r = JSON.parse(line);
      const task = typeof r.task === "string" ? r.task.trim() : "";
      if (typeof r.agentId === "string" && task) byAgent.set(r.agentId, task); // newest wins
    } catch {
      /* a torn or foreign line is skipped */
    }
  }
  taskMemo = { key, byAgent };
  return byAgent;
}

function newestOwnSubject(checkout, from, runGit) {
  if (!runGit || !from || !checkout.head) return "";
  const range = `${from}..${checkout.head}`;
  if (subjectMemo.has(range)) return subjectMemo.get(range);
  let subject = "";
  try {
    subject = String(runGit(["log", "-1", "--format=%s", range], { cwd: checkout.root }) ?? "")
      .split("\n")[0]
      .trim();
  } catch {
    return ""; // a git failure is not cached: the next call may succeed
  }
  subjectMemo.set(range, subject);
  return subject;
}

function forbiddenNames(checkout) {
  const names = new Set();
  const add = (v) => {
    if (typeof v === "string" && v) names.add(v.toLowerCase());
  };
  add(checkout.branch);
  if (typeof checkout.branch === "string") add(checkout.branch.replace(/^refs\/heads\//, ""));
  add(checkout.adminName);
  if (checkout.root) add(basename(checkout.root));
  return names;
}

function isNameLike(label, forbidden) {
  const l = label.toLowerCase();
  return forbidden.has(l) || forbidden.has(l.replace(/^refs\/heads\//, ""));
}

/**
 * @param {string} home studio home (primary working tree)
 * @param {{ root: string, adminName: string|null, head?: string, branch?: string|null, primary?: boolean }} checkout
 * @param {{ runGit?: Function, fsLike?: object, base?: string, canonicalHead?: string, runLogPath?: string }} [opts]
 *   `base` — the checkout's merge-base with canonical (graph.json); `canonicalHead` is the fallback
 *   range start (`canonical..head` = the checkout's own commits).
 * @returns {{ label: string|null, source: "task"|"commit"|null }}
 */
export function checkoutLabel(home, checkout, opts = {}) {
  if (!checkout) return NONE;
  if (checkout.primary) return { label: "Main project", source: null };
  const { runGit, fsLike = nodeFs, base, canonicalHead } = opts;
  const forbidden = forbiddenNames(checkout);
  const agent = AGENT_ADMIN.exec(checkout.adminName ?? "");
  if (agent) {
    const task = tasksByAgent(opts.runLogPath ?? join(home, RUN_LOG), fsLike).get(agent[1]);
    if (task && !isNameLike(task, forbidden)) return { label: task, source: "task" };
  }
  const subject = newestOwnSubject(checkout, base ?? canonicalHead, runGit);
  if (subject && !isNameLike(subject, forbidden)) return { label: subject, source: "commit" };
  return NONE;
}
