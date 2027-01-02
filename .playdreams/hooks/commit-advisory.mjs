/**
 * Advisory (NEVER a deny) for the three `git commit` shapes that sweep another lane's work into
 * your commit on a shared checkout (I211 + I014/I170/I186/I189/I213/I256/I258/I283/I289/I304):
 *
 *   1. `git commit -a` / `--all` / a bundle holding `a` (`-am`) — commits every tracked edit in the
 *      tree, including a dispatched implementer's uncommitted deliverable.
 *   2. `git commit --amend` while another session is live — amend commits whatever is in the INDEX
 *      at amend time, so a concurrent `git add` lands in YOUR commit.
 *   3. a pathspec-less `git commit` while the index holds staged paths OUTSIDE the files the caller
 *      changed. "The caller's files" is what the same command `git add`/`rm`/`mv`-ed before the
 *      commit — the only part of the caller's intent this payload carries. A split
 *      `git add x` … later `git commit -m` therefore warns whenever anything is staged; that is the
 *      intended nudge toward `git commit -- <paths>` or commit-own.
 *
 * Owner decision: advisory only. Whether a sweep is wanted is not decidable here (a director may
 * mean it), so this prints and lets the command run. Each warning names commit-own, the helper that
 * commits exactly a patch or path set from a private index.
 *
 * Cost: case 3 spawns ONE `git diff --cached` — only for a pathspec-less commit. Case 2 reads the
 * session records (`.playdreams/var/state/sessions/`) — only for an amend. Everything else is pure.
 * Every dependency failure fails OPEN (no warning), never toward a deny.
 */

import { resolve } from "node:path";
import { execFileSync } from "../scripts/lib/env-child.mjs";
import { HARNESS_ROOT } from "../scripts/paths.mjs";
import { readSessionRecords } from "../scripts/session-record.mjs";

// `git commit` options that take a SEPARATE value token (the `--x=y` form is self-contained).
const LONG_WITH_VALUE = new Set([
  "--message",
  "--file",
  "--reuse-message",
  "--reedit-message",
  "--fixup",
  "--squash",
  "--author",
  "--date",
  "--template",
  "--cleanup",
  "--trailer",
]);
const SHORT_WITH_VALUE = new Set(["m", "F", "C", "c", "t"]);

/** Parse the tokens after `commit`: { all, amend, scoped }. */
export function parseCommit(rest) {
  const t = (rest ?? []).filter((s) => s !== "");
  const out = { all: false, amend: false, scoped: false };
  for (let i = 0; i < t.length; i++) {
    const tok = t[i];
    if (tok === "--") {
      out.scoped = out.scoped || t.length > i + 1;
      break;
    }
    if (tok === "--all") out.all = true;
    else if (tok === "--amend") out.amend = true;
    else if (tok.startsWith("--pathspec-from-file")) out.scoped = true;
    else if (tok.startsWith("--")) {
      if (!tok.includes("=") && LONG_WITH_VALUE.has(tok)) i++;
    } else if (tok.startsWith("-") && tok.length > 1) {
      // A short bundle: `-qam msg`. A value-taking letter eats the rest of the bundle or the next token.
      for (let k = 1; k < tok.length; k++) {
        const ch = tok[k];
        if (ch === "a") out.all = true;
        if (SHORT_WITH_VALUE.has(ch)) {
          if (k === tok.length - 1) i++;
          break;
        }
      }
    } else out.scoped = true; // a bare pathspec operand
  }
  return out;
}

/** Paths a segment stages: the operands of `git add|rm|mv` (flags dropped). */
export function stagedBy(sub, rest) {
  if (!["add", "rm", "mv"].includes(sub)) return [];
  return (rest ?? []).filter((s) => s !== "" && s !== "--" && !s.startsWith("-"));
}

/** Default dep: staged paths NOT covered by `mine`, via git's own exclude pathspecs. */
export function stagedOutsideViaGit(cwd, mine) {
  const excludes = mine.map((p) => `:(exclude)${p}`);
  const out = execFileSync(
    "git",
    ["diff", "--cached", "--name-only", "-z", "--", ":/", ...excludes],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 },
  );
  return out.split("\0").filter(Boolean);
}

/** Default dep: how many OTHER sessions have a live record for this harness. */
export function otherLiveSessionsViaRecords(payload) {
  const self = String(payload?.session_id ?? "");
  return readSessionRecords(HARNESS_ROOT).filter((r) => r.sessionId !== self).length;
}

const HELPER =
  "`node .playdreams/scripts/commit-own.mjs --paths <yours> -m <msg>` (or `--patch <diff>` for hunks)";

const ALL_WARN = [
  "WARN (shared tree): `git commit -a` commits EVERY tracked edit in this checkout, including other",
  "  agents' uncommitted work. Bound it: `git commit -m <msg> -- <your paths>`, or for hunk-level",
  `  safety use commit-own: ${HELPER}.`,
].join("\n");

const amendWarn = (n) =>
  [
    `WARN (shared tree): \`git commit --amend\` with ${n} other session(s) live — amend commits whatever`,
    "  is in the INDEX right now, so a concurrent `git add` lands in YOUR commit. Make a new commit",
    `  instead, bounded by paths — commit-own: ${HELPER}.`,
  ].join("\n");

const foreignWarn = (paths) =>
  [
    "WARN (shared tree): this pathspec-less `git commit` will also commit staged paths you did not",
    `  stage here: ${paths.slice(0, 8).join(", ")}${paths.length > 8 ? `, … (+${paths.length - 8})` : ""}.`,
    `  Bound it: \`git commit -m <msg> -- <your paths>\`, or use commit-own: ${HELPER}.`,
  ].join("\n");

/**
 * @param {Array<{sub: string, rest: string[], dir: string|null}>} invocations every `git <sub>` in
 *   the command, in order
 * @param {object} payload the PreToolUse payload (cwd, session_id)
 * @param {{stagedOutside?: Function, otherLiveSessions?: Function}} deps
 * @returns {string[]} warnings (possibly empty)
 */
export function commitWarnings(invocations, payload, deps = {}) {
  const stagedOutside = deps.stagedOutside ?? stagedOutsideViaGit;
  const otherLive = deps.otherLiveSessions ?? otherLiveSessionsViaRecords;
  const warnings = [];
  const mine = [];
  for (const inv of invocations) {
    if (inv.sub !== "commit") {
      mine.push(...stagedBy(inv.sub, inv.rest));
      continue;
    }
    const c = parseCommit(inv.rest);
    if (c.all) warnings.push(ALL_WARN);
    if (c.amend) {
      try {
        const n = otherLive(payload);
        if (n > 0) warnings.push(amendWarn(n));
      } catch {
        /* unknown liveness: fail open */
      }
    }
    if (!c.all && !c.scoped) {
      try {
        const base = payload?.cwd ?? process.cwd();
        const cwd = inv.dir ? resolve(base, inv.dir) : base;
        const foreign = stagedOutside(
          cwd,
          mine.map((p) => p.replaceAll("\\", "/")),
        );
        if (foreign.length) warnings.push(foreignWarn(foreign));
      } catch {
        /* not a repo / git missing: fail open */
      }
    }
  }
  return [...new Set(warnings)];
}
