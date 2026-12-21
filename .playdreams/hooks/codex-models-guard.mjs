/**
 * PreToolUse (Write, Edit, NotebookEdit, Bash, PowerShell): the Codex reviewer's selection file
 * `.playdreams/var/state/codex-models.json` is TOOL-AUTHORED. It holds what decides a review's
 * spend and floor — the accepted model per role, the cost ceiling and project tier attestations
 * (`attestedBy: "owner"`) — so an agent that could hand-write it could raise its own ceiling or
 * attest its own tier, and the `by: "owner"` / `attestedBy: "owner"` fields would mean nothing.
 *
 * THREAT MODEL. This hook stops a COOPERATING agent from writing owner state by mistake or by a
 * casual workaround. A lexical check of tool input cannot be a sandbox against a deliberately
 * adversarial agent (a script file, a path built at runtime, an interpreter reading its code from
 * elsewhere all pass). The real money and permission controls are in the wrapper: the cost
 * ceiling it checks before every spend, `--allow-bypass` for any unsandboxed run, and the
 * owner-run commands the codex-exec guard keeps from agents.
 *
 * Its only writers are the wrapper's Node commands: `codex-review.mjs models accept` (an agent may
 * run it after the user picks) and the owner-run `models ceiling` / attestation paths. For EVERY
 * identity: a Write/Edit/NotebookEdit whose NORMALISED path is the file is denied, and a shell
 * command that names the file and writes it (any redirect token, a mutating verb, a copy/move, git
 * checkout/restore, an interpreter one-liner, a glob that could expand to it) is denied. Reading it
 * (cat, Get-Content, jq, git diff/log/show) stays allowed. No spawn, no filesystem.
 */
import nodePath from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";

const REL = ".playdreams/var/state/codex-models.json";
const FILE_RE = /(?:^|[/"'\s=:(<>])codex-models\.json(?![\w.-])/i;
const GLOB_WORD = /\S*codex-models\S*[*?[]\S*|\S*[*?[]\S*codex-models\S*/i;
export const MUTATING =
  /\b(?:cp|mv|rm|tee|truncate|dd|ln|install|sed\s+-i|perl|python[\d.]*|py|node|deno|bun|ruby|copy-item|move-item|remove-item|rename-item|set-content|add-content|out-file|clear-content|new-item|copy|move|del|erase|ren|cpi|mi|ri|sc|ac|robocopy|xcopy|powershell|pwsh|iex|invoke-expression|git\s+(?:-\S+\s+)*(?:checkout|restore|stash|reset|apply|mv|rm|switch))\b/i;
// Any redirect token is a write, whatever precedes it: `>`, `>>`, `2>`, `>|`, `>&`, `&>`.
export const REDIRECT = />/;
export const ONE_LINER =
  /\b(?:node|bun|deno)(?:\.exe)?\s+(?:\S+\s+)*?(?:-e|-p|--eval|--print|--input-type\S*)\b|\bpython[\d.]*(?:\.exe)?\s+(?:\S+\s+)*?-c\b|\b(?:pwsh|powershell)(?:\.exe)?\b[^\n]*?\s-(?:c|command|encodedcommand|e)\b|\b(?:iex|invoke-expression)\b/i;
// Simple-command separators, but never a `|` or `&` that belongs to a redirect (`>|`, `>&`, `&>`).
export const SEPARATOR = /(?<![>&|])(?:\|\||&&|[;|&\n])(?![>&])/;

const REASON = [
  "BLOCKED (codex-models-guard): .playdreams/var/state/codex-models.json is written only by the wrapper's",
  "  own commands — `node .playdreams/scripts/codex-review.mjs models accept <role> <model>` after the user",
  "  picks; the cost ceiling and tier attestations are OWNER-RUN (the user's `!` prefix or their terminal).",
  "  Reading it is fine (cat / Get-Content / models show).",
].join("\n");

const deny = { block: true, reason: REASON };

/** A path as the OS will open it: absolute, trailing dots/spaces dropped per component, case-folded on Windows. */
export function normalisePath(p, cwd, platform = process.platform) {
  const win = platform === "win32";
  const parts = String(p).split(/[\\/]+/);
  const cleaned = win ? parts.map((c) => (/^\.+$/.test(c) ? c : c.replace(/[. ]+$/, ""))) : parts;
  const path = win ? nodePath.win32 : nodePath.posix;
  const abs = path.resolve(cwd, cleaned.join(path.sep)).replaceAll("\\", "/");
  return win ? abs.toLowerCase() : abs;
}

function isSelectionFile(p, payload, platform) {
  const cwd = payload?.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const roots = [cwd, process.env.CLAUDE_PROJECT_DIR].filter(Boolean);
  const got = normalisePath(p, cwd, platform);
  const want = roots.map((r) => normalisePath(REL, r, platform));
  // Another checkout's or worktree's selection file is the same kind of owner state.
  return want.includes(got) || got.endsWith(platform === "win32" ? REL.toLowerCase() : REL);
}

/** The command with every quote and escape removed — two ways, as a `\` may be a path separator. */
export const spellings = (c) => [
  c.replace(/["'`^]/g, "").replace(/\\/g, "/"),
  c.replace(/["'`^\\]/g, ""),
];

export function decide(payload, { platform = process.platform } = {}) {
  const tool = payload?.tool_name;
  const input = payload?.tool_input ?? {};
  if (tool === "Write" || tool === "Edit" || tool === "NotebookEdit") {
    const p = input.file_path ?? input.notebook_path;
    if (typeof p !== "string" || p === "") return { block: false };
    return isSelectionFile(p, payload, platform) ? deny : { block: false };
  }
  if (tool !== "Bash" && tool !== "PowerShell") return { block: false };
  const raw = input.command;
  if (typeof raw !== "string") return { block: false };
  for (const c of spellings(raw)) {
    if (!/codex/i.test(c)) continue;
    // Judged per simple command, so a verb or flag in ANOTHER pipeline stage (`node --test … |
    // grep -E`) is not read as writing this file. A one-liner may split the name across string
    // pieces (`'codex'+'-models.json'`), so `+` and spaces are removed before matching it.
    for (const seg of c.split(SEPARATOR)) {
      if (ONE_LINER.test(seg) && /codex-models\.json/i.test(seg.replace(/[+\s]/g, ""))) return deny;
      if (GLOB_WORD.test(seg)) return deny; // fail closed: a glob could expand to the file
      if (FILE_RE.test(seg) && (MUTATING.test(seg) || REDIRECT.test(seg))) return deny;
    }
  }
  return { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (d.block) writeDeny(d.reason);
  process.exit(0);
}
