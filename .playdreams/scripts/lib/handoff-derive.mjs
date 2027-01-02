// Derivation for the "where you left off" note (handoff-note.mjs): what the `.git/HEAD` file and the
// scope ledger can settle. File reads only, no process spawn, because the PreCompact hook runs it.
// An absent signal leaves its field out, never a placeholder.
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { HARNESS_ROOT, SCOPE_STATE } from "../paths.mjs";

export const clean = (s) =>
  String(s ?? "")
    .replace(/-->/g, "->")
    .replace(/\s+/g, " ")
    .trim();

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

/** Every field git and the ledger can settle. Absent signal: absent field. */
export function deriveHandoff({ root = HARNESS_ROOT, scope } = {}) {
  const f = {};
  const state = scopeState(scope === undefined ? readScope(root) : scope);
  if (state) f.state = state;
  const branch = gitBranchAt(root);
  if (branch) f.where = `branch ${branch}`;
  return f;
}
