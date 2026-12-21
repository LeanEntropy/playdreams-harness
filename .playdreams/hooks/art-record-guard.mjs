// art-record-guard — PreToolUse core (routed by pretool-dispatch for Write/Edit/NotebookEdit and
// Bash/PowerShell) that keeps Jen's art verdict and the verify state from being shortcut (B12).
//
// THIS IS A GUARDRAIL, NOT A TRUST BOUNDARY (owner decision, terra wave 6b). It stops the honest
// shortcut — an agent hand-writing a record, restoring one from git, copying one into place, or running
// the verdict CLI as somebody other than Jen. It does NOT stop a determined adversary: a script outside
// the harness that assembles the path at runtime and writes the file directly is not detected, and
// nothing here pretends otherwise. A real boundary would need an out-of-process signer or OS-level
// file ownership, which this harness does not have.
//
// Three rules:
//   1. ONLY JEN RECORDS A VERDICT. A shell command that runs `jen-verdict.mjs` (node/bun/deno) is
//      allowed only when the writer identity is Jen alone, resolved by the SAME resolver the
//      ownership guard uses (ownership.mjs resolveWriters): the runtime `agent_type` of a dispatched
//      subagent, else the live track claims plus the /jen adoption marker. The orchestrator, any
//      other persona, an unknown runtime agent, or an ambiguous jen+other candidate set is DENIED.
//   2. THE VERIFY STATE IS TOOL-AUTHORED. feature-verify.json (every section, `art` included), the
//      per-feature UI baseline and the UI hash cache are written only by their Node writers
//      (feature-verify-record.mjs, ui-baseline.mjs, ui-digest.mjs) running inside a runner. For
//      EVERY identity: a Write/Edit of those files is denied; a shell command that names one of them
//      and writes it (a redirect / Set-Content target) or carries a mutating verb or an interpreter
//      is denied — including git checkout/restore/stash/reset naming them and git show/cat-file
//      output that is redirected or piped into a writer (plain read-only git stays allowed), copy/move tools
//      (cp, mv, Copy-Item, Move-Item, robocopy, xcopy) and interpreter one-liners (node -e/-p/--eval,
//      python -c, pwsh/powershell -Command, iex) that name them even split (`'ui-baseline'+'.json'`);
//      reading them with cat/Get-Content/jq or git diff/log stays allowed; a shell command or a file
//      write outside the harness's own .playdreams/{scripts,hooks}/ that names the writer API
//      (writeVerifyRecord / recordJenVerdict / stampUiBaseline) is denied.
//
//   3. THE KNOWLEDGE OUTBOX IS HOOK-AUTHORED (the only route out of a project): see
//      lesson-journal-guard.mjs, which this core routes for every identity.
//
// KNOWN LIMITS (stated, not hidden):
//   - The /jen persona is SELF-ASSERTED inside the main session: whoever runs /jen (or writes the
//     adoption marker) is Jen for rule 1. A dispatched subagent's runtime identity is not.
//   - Shell detection is SPELLING-BASED, like ownership-guard's: an indirect write (a variable path,
//     an alias, a script file that builds the path at runtime) is not seen — a deliberate bypass is
//     possible, by design of a guardrail. The harness tree itself
//     (.playdreams/scripts|hooks) is trusted — it is where the legitimate writers live.
import { isAbsolute, relative, resolve } from "node:path";
import { bashIoTargets } from "../scripts/lib/bash-io-targets.mjs";
import { journalRefusal } from "../scripts/lib/lesson-journal-guard.mjs";
import { resolveWriters } from "../scripts/ownership.mjs";

const PROTECTED = ["feature-verify.json", "ui-baseline.json", "ui-hash-cache.json"];
const PROTECTED_RE = /(?:^|[\\/"'\s=])(?:feature-verify|ui-baseline|ui-hash-cache)\.json/i;
const MUTATING =
  /\b(?:cp|mv|rm|tee|truncate|dd|ln|install|sed\s+-i|perl|python[\d.]*|py|node|deno|bun|ruby|copy-item|move-item|remove-item|rename-item|set-content|add-content|out-file|clear-content|new-item|copy|move|del|erase|ren|cpi|mi|ri|sc|ac|robocopy|xcopy|powershell|pwsh|iex|invoke-expression|git\s+(?:-\S+\s+)*(?:checkout|restore|stash|reset|apply|mv|rm|switch))\b/i;
// Read-only git (show, cat-file, log, diff, blame) on the verify state is ALLOWED — unless its
// output is redirected (`>`, not `2>&1`). A pipe into a writer (`| tee`, `| Out-File`, ...) needs no
// rule of its own: the writer's verb is in MUTATING, so the mutating rule below denies it.
const GIT_READ = /\bgit\s+(?:-\S+\s+)*(?:show|cat-file|log|diff|blame)\b/i;
const REDIRECT = /(?:^|[^\d&>])>/;
// Interpreter one-liners: any mention of a protected file STEM (a split `'ui-baseline'+'.json'` included).
const PROTECTED_STEM = /feature-verify|ui-baseline|ui-hash-cache/i;
const ONE_LINER =
  /\b(?:node|bun|deno)(?:\.exe)?\s+(?:\S+\s+)*?(?:-e|-p|--eval|--print|--input-type\S*)\b|\bpython[\d.]*(?:\.exe)?\s+(?:\S+\s+)*?-c\b|\b(?:pwsh|powershell)(?:\.exe)?\b[^\n]*?\s-(?:c|command|encodedcommand|e)\b|\b(?:iex|invoke-expression)\b/i;
const WRITER_API = /\b(?:writeVerifyRecord|recordJenVerdict|stampUiBaseline)\b/;
const RUNS_JEN_VERDICT =
  /\b(?:node|bun|deno)(?:\.exe)?\b[^;&|\n]*\bjen-verdict(?:\.mjs)?(?![\w.-])/i;
const HARNESS_CODE = /^\.playdreams\/(?:scripts|hooks)\//;

const TOOL_AUTHORED =
  "is TOOL-AUTHORED (feature-verify-record.mjs / ui-baseline.mjs / ui-digest.mjs write it inside the runners) — " +
  "never hand-write it. Run the runner (run-smoke / run-capture / jen-verdict.mjs as Jen) instead.";

const relOf = (p, root) =>
  relative(root, isAbsolute(p) ? resolve(p) : resolve(root, p)).replaceAll("\\", "/");
const isProtectedPath = (p) => {
  const base = String(p).replaceAll("\\", "/").split("/").pop().toLowerCase();
  return PROTECTED.some((n) => base === n || base.startsWith(`${n}.`)); // tmp/lock siblings too
};

/** Is the writer identity Jen and only Jen? Reuses the ownership guard's resolver. */
export function jenIdentity(payload, { root = process.cwd(), track } = {}) {
  const w =
    track != null
      ? { tracks: [track].flat(), source: "injected" }
      : resolveWriters(payload ?? {}, { root });
  const ok = w.tracks.length > 0 && w.tracks.every((t) => t === "jen");
  return { ok, tracks: w.tracks, source: w.source };
}

export function decide(payload, { root = process.cwd(), track } = {}) {
  // The knowledge outbox is hook-authored the same way (lesson-journal-guard.mjs).
  const journal = journalRefusal(payload, { root });
  if (journal) return { block: true, reason: journal };
  const ti = payload?.tool_input ?? {};
  const tool = payload?.tool_name ?? "";
  const filePath = ti.file_path ?? ti.notebook_path;
  if (filePath) {
    if (isProtectedPath(filePath))
      return { block: true, reason: `${relOf(filePath, root)} ${TOOL_AUTHORED}` };
    const text = `${ti.content ?? ""}\n${ti.new_string ?? ""}\n${ti.new_source ?? ""}`;
    if (WRITER_API.test(text) && !HARNESS_CODE.test(relOf(filePath, root)))
      return {
        block: true,
        reason: `${relOf(filePath, root)} would call the verify-record writer API outside the harness — the art/verify records ${TOOL_AUTHORED}`,
      };
    return { block: false };
  }
  if ((tool !== "Bash" && tool !== "PowerShell") || typeof ti.command !== "string")
    return { block: false };
  const cmd = ti.command;
  const writes = bashIoTargets(cmd).writeTargets.filter(isProtectedPath);
  if (writes.length) return { block: true, reason: `${writes[0]} ${TOOL_AUTHORED}` };
  if (PROTECTED_RE.test(cmd) && GIT_READ.test(cmd) && REDIRECT.test(cmd))
    return {
      block: true,
      reason: `this git read sends a verify-state file's content into a file (redirect); the file ${TOOL_AUTHORED}`,
    };
  if (PROTECTED_RE.test(cmd) && MUTATING.test(cmd))
    return {
      block: true,
      reason: `this command names a verify-state file with a mutating verb or interpreter; the file ${TOOL_AUTHORED}`,
    };
  if (PROTECTED_STEM.test(cmd) && ONE_LINER.test(cmd))
    return {
      block: true,
      reason: `this interpreter one-liner names the verify state; the file ${TOOL_AUTHORED}`,
    };
  if (WRITER_API.test(cmd))
    return {
      block: true,
      reason: `this command calls the verify-record writer API directly; the art/verify records ${TOOL_AUTHORED}`,
    };
  if (RUNS_JEN_VERDICT.test(cmd)) {
    const id = jenIdentity(payload, { root, track });
    if (!id.ok)
      return {
        block: true,
        reason:
          `jen-verdict.mjs records Jen's art verdict and may only be run BY Jen — the writer identity here is ` +
          `[${id.tracks.join(", ") || "none"}] (from ${id.source}). Dispatch the jen agent (or adopt /jen) to judge the ` +
          "capture and record the verdict; the orchestrator never records it on her behalf.",
      };
  }
  return { block: false };
}
