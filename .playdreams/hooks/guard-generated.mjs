// PreToolUse(Write|Edit) hook: block hand-edits to files no one may write by
// hand — the GENERATED skills (.agents/skills: edit the source under .playdreams,
// then run projection-build.mjs) and the vendored
// _bmad/ module (customizations live in .playdreams/ or at project level).
// This is the single-writer rule for the build layer enforced structurally,
// not via prose. projection-build/install-into write via node fs and
// are unaffected (hooks intercept tool calls only).
// Block contract (every harness PreToolUse hook): the deny JSON alone on stdout,
// exit 0 — NOT stderr + exit 2, which fails open on runtimes that read only the
// JSON form. Built by writeDeny (hook-io.mjs), which explains the choice.

import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { CODEX_SKILLS, isGeneratedForCodex } from "../scripts/lib/host.mjs";
import { escapesDir } from "../scripts/lib/win-cmd.mjs";

// repo-relative path -> reason string if protected, else null
export function classifyProtected(relPath) {
  const p = String(relPath).replace(/\\/g, "/").replace(/^\.\//, "");
  if (p.startsWith("_bmad/"))
    return "vendored BMAD module (_bmad/) — never edit; PlayDreams customizations live in .playdreams/ or at project level.";
  return null;
}

// .agents/skills also holds the user's own skills, so there the file's header decides.
function generatedCodexSkill(abs, relPath) {
  const p = relPath.replace(/\\/g, "/");
  if (!p.startsWith(`${CODEX_SKILLS}/`)) return null;
  try {
    if (!isGeneratedForCodex(p, readFileSync(abs, "utf8"))) return null;
  } catch {
    return null; // a new file
  }
  return `GENERATED projection (${CODEX_SKILLS}/) — edit the source its first line names and run: node .playdreams/scripts/projection-build.mjs`;
}

// Decision for a PreToolUse payload (wrapped or legacy flat shape).
// Returns { block, reason } where reason becomes permissionDecisionReason.
export function decide(payload, cwd = process.cwd()) {
  const ti = payload?.tool_input ?? payload ?? {};
  const filePath = ti.file_path ?? "";
  if (!filePath) return { block: false };
  const rel = relative(resolve(cwd), resolve(cwd, filePath));
  if (escapesDir(rel)) return { block: false }; // outside this project — not ours to police
  const reason = classifyProtected(rel) ?? generatedCodexSkill(resolve(cwd, rel), rel);
  if (!reason) return { block: false };
  return { block: true, reason: `BLOCKED: ${filePath} is a ${reason}` };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (!d.block) process.exit(0);
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
