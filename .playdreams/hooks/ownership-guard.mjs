// PreToolUse: enforce Stage-4 single-writer ownership for inline personas, dispatched personas
// and bound implementers. Unknown writers and the orchestrator still fail open.
//
// WHO IS WRITING (the defect this resolution layer exists for). The guard used to read ONE
// session-global marker, so a DISPATCHED persona was judged against whatever an earlier inline
// /civi or /jen adoption left behind: a dispatched Jen was refused her OWN art-direction.json,
// and the workaround (flip the marker, write, restore) wrote the stale value back and then
// blocked the orchestrator's own edits. Writers are now resolved by ownership.resolveWriters:
//   1. a runtime persona or a role bound to the agent's dispatch ID;
//   2. otherwise the union of live per-agent track CLAIMS and the session-global marker.
// That union is the CANDIDATE SET, and ownershipDecision requires unanimity among PERSONA
// candidates to allow: an UNCONSTRAINED candidate (orchestrator/unknown) still fails the whole
// decision open, but two live personas that disagree about a path REFUSE it rather than each
// excusing the other. Excusing was a hole — inline Civi wrote Jen's art/ unblocked purely
// because a concurrent Jen dispatch held a claim, i.e. the guard switched itself off exactly
// when two personas were active. The refusal names both remedies (return the main session to
// /orchestrator; release the finished claim).
//
// RUNTIME IDENTITY. Named personas keep their tracks. For a general-purpose agent, the runtime
// sidecar maps agent_id to the Task/Agent tool_use_id recorded by ownership-grant.mjs. That
// dispatch alone supplies the dev track or reviewer role. An unbound general-purpose agent stays
// unconstrained. Claims remain available to runtimes without identity.
//
// KNOWN MISSES for the Bash/PowerShell WRITE path (spelling-based, and this REGRESSES NOTHING — the
// pre-change guard checked no shell writes at all, so every one of these was already unguarded): a
// `cp`/`mv`/`tee` write, `sed -i` in-place editing, a variable/expression write target (`> $OUT`,
// `Set-Content -Path $p`, `Join-Path …`), and PowerShell cmdlet aliases (`sc` for Set-Content). A
// dispatched persona that must cross the partition asks via its Task nextSteps.
// Interpreter one-liners (python -c, node -e, `python - <<EOF`) are BEST-EFFORT and ADVISORY: literal
// paths, and literals the script glues together (`+`, path.join, Path / …), are judged; a path
// COMPUTED at runtime (decoded, from argv/env, built from a non-literal) is NOT caught, and the guard
// does not fail closed on it (lib/interpreter-write-targets.mjs; pinned as a known gap in a test).
//
// GRANTS AND TEMP DIRS (B19). A refusal can be lifted by an `OWNERSHIP-GRANT: <track> <glob>`
// line in THAT dispatch's prompt (ownership-grant.mjs binds it to the dispatch/session/transcript
// and clears it on SubagentStop). The grant store itself is refused to every subagent write
// path. A shell write outside the project whose REAL path (symlinks/junctions resolved) lands in
// os.tmpdir(), the session scratchpad or `/tmp/` is not an owned file and passes
// (scripts/lib/temp-write.mjs; absolute spellings only, no `..`).
//
// Block contract (every harness PreToolUse hook): the deny JSON alone on stdout,
// exit 0 — NOT stderr + exit 2, which fails open on runtimes that read only the
// JSON form. Built by writeDeny (hook-io.mjs), which explains the choice.
import { isAbsolute, relative, resolve } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { gameDirRel, readConfig } from "../scripts/game-dir.mjs";
import { bashIoTargets } from "../scripts/lib/bash-io-targets.mjs";
import { interpreterWriteTargets } from "../scripts/lib/interpreter-write-targets.mjs";
import { isTempWrite } from "../scripts/lib/temp-write.mjs";
import { escapesDir } from "../scripts/lib/win-cmd.mjs";
import { BLOCKED_BY_TRACK, ownershipDecision, resolveWriters } from "../scripts/ownership.mjs";
import {
  excusedByGrants,
  GRANTS_DIR,
  grantRoot,
  grantsFor,
  isGrantStoreWrite,
} from "./ownership-grant.mjs";
import { messageGrantsFor } from "./ownership-grant-message.mjs";

const GRANT_STORE_REASON =
  `a subagent may not write the ownership-grant store (${GRANTS_DIR}/) — only the hook writes it. ` +
  "Ask the orchestrator for an OWNERSHIP-GRANT line in your dispatch prompt instead.";

// Repo-relative form (against `base`, default cwd) with FORWARD slashes (relative() yields `\` on
// Windows, which the ownership reason string and downstream matchers must not see), or a marker:
// "escape" for a path that leaves the project (`..`, or another drive), null for empty.
function toRel(p, base = process.cwd()) {
  if (!p) return null;
  const rel = relative(process.cwd(), isAbsolute(p) ? resolve(p) : resolve(base, p));
  return escapesDir(rel) ? "escape" : rel.replaceAll("\\", "/");
}

// The base a RELATIVE write resolves against. ONE `cd DIR`/`Set-Location DIR`/`pushd DIR` sets it —
// `cd sub && cat > ../scripts/x.gd` writes the project's scripts/, not somewhere outside it. TWO OR
// MORE cd's cannot be confidently resolved by spelling (`cd sub && cd .. && > x`), so the base is
// ambiguous and a relative write is treated as unverifiable (fail-CLOSED for a persona, below).
function cdBase(command) {
  const re =
    /(?:^|[\s;&(])(?:cd|set-location|sl|pushd|chdir)\s+(?:-\S+\s+)*("[^"]+"|'[^']+'|[^\s;&|]+)/gi;
  const m = [...command.matchAll(re)];
  if (m.length === 0) return { base: process.cwd(), ambiguous: false, raw: null };
  if (m.length > 1) return { base: process.cwd(), ambiguous: true, raw: null };
  const raw = m[0][1].replace(/^['"]|['"]$/g, "");
  return { base: resolve(process.cwd(), raw), ambiguous: false, raw };
}

const ESCAPE_REASON = (target, source) =>
  `shell write to ${target} cannot be verified for single-writer ownership (it escapes the project ` +
  "via '..', or the command changes directory more than once). Report it in nextSteps. " +
  (source === "dispatch-binding"
    ? "The user can write the file themselves or request an `OWNERSHIP-GRANT: dev <glob>` " +
      "line in the dispatch prompt for a verifiable project-relative target."
    : "The user can run the write themselves with the `!` prefix.");

// True when every candidate writer is a CONSTRAINED persona (jen/civi/dani/dev) — i.e. the guard is
// actively policing. An orchestrator/unknown candidate is unconstrained and fails the whole decision
// OPEN, so an unverifiable escaping write is only fail-CLOSED while a persona is genuinely active.
function personaConstrained(activeTrack) {
  const candidates = (Array.isArray(activeTrack) ? activeTrack : [activeTrack]).filter(Boolean);
  return candidates.length > 0 && candidates.every((t) => BLOCKED_BY_TRACK[t]);
}

// Pure decision for a PreToolUse payload. `track`/`gameDir` are injectable for tests;
// `track` may be a single track or a list of candidate writers.
//
// Two write paths reach the same single-writer decision:
//   • Write/Edit — the file_path being written.
//   • Bash/PowerShell — the WRITE targets of the command (redirect/heredoc `cat > owned.gd <<EOF`,
//     `echo … >> owned.gd`, `>&owned.gd`; and PowerShell `Set-Content`/`Add-Content`/`Out-File`/
//     `Tee-Object`). Without this a dispatched agent could write an owned file through a shell
//     redirect and bypass the gate (idx47 — 9 prefabs). A relative target resolves against a leading
//     `cd`; a target that still ESCAPES the project via `..` cannot be classified, so it is
//     fail-CLOSED (blocked) while a persona is active rather than silently allowed.
// `root` (tests) also roots the grant store; production reads grants from the session project.
export function decide(payload, { track, gameDir, root } = {}) {
  const ti = payload?.tool_input ?? payload ?? {}; // wrapped (current) or flat (legacy) shape
  // Not track-dependent and never fails open: the grant store is the hook's alone.
  if (isGrantStoreWrite(payload, root ? { root } : {}))
    return { block: true, reason: GRANT_STORE_REASON };
  // `source` names WHERE the identity came from, so a refusal's remedy points at the right fix
  // (a subagent's runtime identity is not the adoption marker). An injected `track` has none.
  const writers =
    track != null ? { tracks: track, source: undefined } : resolveWriters(payload ?? {}, { root });
  const activeTrack = writers.tracks;
  // A game nested under config.gameDir arrives as e.g. Game/scripts/x.gd — strip it so ownership classifies correctly.
  const gd = gameDir ?? gameDirRel(readConfig(process.cwd()));
  // A refusal is lifted only by an OWNERSHIP-GRANT of THIS dispatch covering the path (see
  // ownership-grant.mjs); grants are looked up lazily, i.e. only once something would be refused.
  let grants = null;
  const judge = (rel) => {
    const verdict = ownershipDecision(activeTrack, rel, gd, { source: writers.source });
    if (!verdict.block) return verdict;
    const gr = { root: root ?? grantRoot() };
    grants ??= [...grantsFor(payload ?? {}, gr), ...messageGrantsFor(payload ?? {}, gr)];
    const g = String(gd)
      .replace(/^\.\/?/, "")
      .replace(/\/+$/, "");
    const paths = g && rel.startsWith(`${g}/`) ? [rel, rel.slice(g.length + 1)] : [rel];
    return excusedByGrants(verdict, paths, grants) ? { block: false, cls: verdict.cls } : verdict;
  };

  const filePath = ti.file_path ?? ti.notebook_path; // Write/Edit, or NotebookEdit
  if (filePath) {
    const rel = toRel(filePath);
    return rel && rel !== "escape" ? judge(rel) : { block: false };
  }

  const tool = payload?.tool_name ?? "";
  if ((tool === "Bash" || tool === "PowerShell") && typeof ti.command === "string") {
    const cd = cdBase(ti.command);
    // + literal paths an interpreter one-liner writes (python -c, node -e, python - <<EOF; A12b).
    const writes = [
      ...bashIoTargets(ti.command).writeTargets,
      ...interpreterWriteTargets(ti.command),
    ];
    for (const target of writes) {
      // A RELATIVE write under an ambiguous (multi-cd) base cannot be classified — treat it like a
      // `..`-escape: fail CLOSED for a constrained persona, fail OPEN for the orchestrator.
      const unresolvable = cd.ambiguous && !isAbsolute(target);
      const rel = unresolvable ? "escape" : toRel(target, cd.base);
      if (!rel) continue;
      if (rel === "escape") {
        if (!unresolvable && isTempWrite(target, cd, payload?.scratchpad_dir)) continue;
        // M4: a bound implementer's write that resolves OUTSIDE the project is not single-writer
        // business (its Write tool to the same path is allowed); the multi-cd ambiguity still denies.
        if (!unresolvable && writers.source === "dispatch-binding") continue;
        if (personaConstrained(activeTrack))
          return { block: true, reason: ESCAPE_REASON(target, writers.source) };
        continue;
      }
      const verdict = judge(rel);
      if (verdict.block) return verdict; // first owned write wins
    }
  }
  return { block: false };
}

if (isEntrypoint(import.meta.url)) {
  let raw = "";
  process.stdin.setEncoding("utf-8");
  for await (const chunk of process.stdin) raw += chunk;
  let payload = {};
  try {
    payload = JSON.parse(raw || "{}");
  } catch {
    process.exit(0);
  }
  let verdict;
  try {
    verdict = decide(payload);
  } catch {
    process.exit(0);
  } // fail open on any error
  if (!verdict.block) process.exit(0);
  const { writeDeny } = await import("./hook-io.mjs");
  writeDeny(`BLOCKED (ownership): ${verdict.reason}`); // JSON deny + exit 0 — never exit 2
  process.exit(0);
}
