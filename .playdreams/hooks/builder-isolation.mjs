/**
 * PreToolUse: keep a footage-to-game BUILDER away from the reference project.
 *
 * THE RULE. A builder reconstructs a game from FOOTAGE and DOMAIN RESEARCH. It never has access
 * to the reference game's project — not the source, not the GDD, not the art. Only the supervisor
 * comparing the build against the reference holds that access.
 *
 * WHAT THIS IS WORTH — read this before trusting it. It is a SPEED BUMP, not a capability
 * boundary. It inspects the SPELLING of a tool call: a file path, a grep path, a shell command
 * string. Every one of those can be reached another way — `node -e` with a computed path, a child
 * process, git plumbing (`git -C <root> show`), an editor, a differently-spelled or symlinked
 * path, an env-var-assembled string, an MCP server with its own filesystem access. It stops the
 * ACCIDENT (an agent that types the path because the path was in its context). It does not stop
 * a determined or a careless one, and no hook of this shape ever could.
 *
 * THE REAL BOUNDARY IS ABSENCE. The builder's environment does not mount the reference at all —
 * the reference is ABSENT, not denied — and the next project has no reference in the first place,
 * which is the configuration the method must be tuned for. This hook exists so that a machine
 * which does happen to hold both trees does not leak one into the other by accident; the decidable
 * control over what actually happened is the leakage canary over builder OUTPUT
 * (scripts/leakage-canary.mjs), which is a test and therefore survives.
 *
 * CONFIGURED BY ENVIRONMENT, NEVER COMMITTED. Reference roots are machine-specific, and
 * committing them would tell every agent where the protected material is — the same mistake in
 * miniature. So:
 *   PLAYDREAMS_REFERENCE_ROOTS   path-list (`;` on Windows, `:` elsewhere) of protected roots.
 *   PLAYDREAMS_REFERENCE_ACCESS  set to "1" in the SUPERVISOR's session — the one session allowed
 *                                to read the reference. Absent = deny.
 * Unset roots = fail OPEN (no protected material declared, nothing to protect).
 *
 * Block contract: the deny JSON alone on stdout, exit 0 (see hook-io.mjs). Escape hatch for the
 * director: run the command yourself with the `!` prefix in the prompt.
 */

import { delimiter, isAbsolute, resolve } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";

const norm = (p) => String(p).replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

// Declared protected roots, absolute and normalized. Empty = the hook is inert.
export function referenceRoots(env = process.env) {
  return String(env.PLAYDREAMS_REFERENCE_ROOTS ?? "")
    .split(delimiter)
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => isAbsolute(s))
    .map((s) => norm(resolve(s)));
}

export const supervisorSession = (env = process.env) => env.PLAYDREAMS_REFERENCE_ACCESS === "1";

// A path is protected when it IS a root or sits under one. Compared on normalized strings with an
// explicit separator so `/games/cozy` never matches `/games/cozy-clone`.
export function pathUnderRoot(p, roots) {
  if (!p) return null;
  const n = norm(isAbsolute(String(p)) ? resolve(String(p)) : String(p));
  return roots.find((r) => n === r || n.startsWith(`${r}/`)) ?? null;
}

// A command NAMES a protected root when the full root path appears in it, or when the root's last
// segment appears followed by a path separator (`cd ../my-game/ && …`). The second form is
// what makes a relative traversal visible; the first is the common case.
export function commandNamesRoot(cmd, roots) {
  if (!cmd) return null;
  const s = norm(cmd);
  for (const r of roots) {
    if (s.includes(r)) return r;
    const leaf = r.slice(r.lastIndexOf("/") + 1);
    if (
      leaf &&
      new RegExp(
        `(?:^|[\\s'"=:,(])[^\\s'"]*\\b${leaf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[/\\\\]`,
      ).test(s)
    )
      return r;
  }
  return null;
}

const reason = (root, what) =>
  [
    `BLOCKED (builder isolation): this ${what} names the reference project root ${root}.`,
    "  A footage-to-game builder works from the FOOTAGE and from DOMAIN RESEARCH only — never from",
    "  the reference project's source, GDD or art. Only the supervisor comparing the build against",
    "  the reference reads that tree, in its own session.",
    "  If you are that supervisor, run with PLAYDREAMS_REFERENCE_ACCESS=1. If you are the builder,",
    "  this is the answer: derive it from the frames, or from what the genre is known to do, and",
    "  record which of the two (see the `research` rung).",
    "  Note: this hook inspects command SPELLING. It stops accidents, not determined access — the",
    "  real boundary is that the reference is absent from a builder's environment.",
  ].join("\n");

export function decide(payload, env = process.env) {
  if (supervisorSession(env)) return { block: false };
  const roots = referenceRoots(env);
  if (roots.length === 0) return { block: false };
  const tool = payload?.tool_name ?? "";
  const ti = payload?.tool_input ?? {};
  if (tool === "Read" || tool === "Edit" || tool === "Write") {
    const r = pathUnderRoot(ti.file_path, roots);
    if (r) return { block: true, reason: reason(r, "file path"), file: ti.file_path };
  }
  if (tool === "Grep" || tool === "Glob") {
    const r = pathUnderRoot(ti.path, roots);
    if (r) return { block: true, reason: reason(r, "search path"), file: ti.path };
  }
  if (tool === "Bash" || tool === "PowerShell") {
    const r = commandNamesRoot(ti.command, roots);
    if (r) return { block: true, reason: reason(r, "command") };
  }
  return { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (!d.block) process.exit(0);
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
