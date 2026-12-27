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
//      (writeVerifyRecord / recordJenVerdict / stampUiBaseline) is denied; a note, a search or a commit
//      message may name it, a document that agents load by themselves may not. The release record
//      (release-verify.json: the release checks and the user's yes for an unchecked pack) is held the
//      same way, so are the test records (test-first/<ID>.json: test-first.mjs writes them), and no file saved outside the harness, a document apart, may carry the command for
//      that yes or import the record's writer.
//
//   3. THE KNOWLEDGE OUTBOX IS HOOK-AUTHORED (the only route out of a project): see
//      lesson-journal-guard.mjs, which this core routes for every identity.
//
// KNOWN LIMITS (stated, not hidden):
//   - The /jen persona is SELF-ASSERTED inside the main session: whoever runs /jen (or writes the
//     adoption marker) is Jen for rule 1. A dispatched subagent's runtime identity is not.
//   - Shell detection is SPELLING-BASED, like ownership-guard's: an indirect write (an alias, a path
//     built at runtime, in a script file or by `$(…)`) is not seen — a deliberate bypass is possible,
//     by design of a guardrail. The harness tree itself
//     (.playdreams/scripts|hooks) is trusted — it is where the legitimate writers live.
import { isAbsolute, relative, resolve } from "node:path";
import { bashIoTargets } from "../scripts/lib/bash-io-targets.mjs";
import { judgeShapes } from "../scripts/lib/harmless-shapes.mjs";
import { journalRefusal } from "../scripts/lib/lesson-journal-guard.mjs";
import { treeHits } from "../scripts/lib/shell-copy-targets.mjs";
import { shellWriteTargets } from "../scripts/lib/shell-write-targets.mjs";
import { resolveWriters } from "../scripts/ownership.mjs";
import { isNote, loadedByAgents } from "./lib/agent-docs.mjs";
import { harnessFilesRefusal } from "./lib/harness-files.mjs";
import {
  isProtectedPath,
  PROTECTED_RE,
  partTexts,
  recordWrite,
  savedTexts,
} from "./lib/record-writes.mjs";

// Read-only git (show, cat-file, log, diff, blame) on the verify state is ALLOWED — unless its
// output is redirected (`>`, not `2>&1`). A pipe into a writer (`| tee`, `| Out-File`, ...) needs no
// rule of its own: the writer's verb is a mutating one, which record-writes.mjs denies.
const GIT_READ = /\bgit\s+(?:-\S+\s+)*(?:show|cat-file|log|diff|blame)\b/i;
const REDIRECT = /(?:^|[^\d&>])>/;
// Interpreter one-liners: any mention of a protected file STEM (a split `'ui-baseline'+'.json'` included).
const PROTECTED_STEM =
  /state[\\/]+test-first(?![\w.-])|['"]test-first['"]|feature-verify|release-verify(?!-core)|ui-baseline|ui-hash-cache/i;
const ONE_LINER =
  /\b(?:node|bun|deno)(?:\.exe)?\s+(?:\S+\s+)*?(?:-e|-p|--eval|--print|--input-type\S*)\b|\bpython[\d.]*(?:\.exe)?\s+(?:\S+\s+)*?-c\b|\b(?:pwsh|powershell)(?:\.exe)?\b[^\n]*?\s-(?:c|command|encodedcommand|e)\b|\b(?:iex|invoke-expression)\b/i;
const WRITER_API = /\b(?:writeVerifyRecord|recordJenVerdict|stampUiBaseline)\b/;
// In a saved file only: the command that allows an unchecked pack (typed by the user with !; a shell
// command naming it is self-unlock-guard's) and the modules that write the release record.
const RELEASE_CODE =
  /\brecord-unverified\b|\brecordUnverifiedPack\b|\brelease-verify-(?:record|writer)(?!\.test\b)\b/;
const STATE = ".playdreams/var/state"; // the folder that holds them
const RUNS_JEN_VERDICT =
  /\b(?:node|bun|deno)(?:\.exe)?\b[^;&|\n]*\bjen-verdict(?:\.mjs)?(?![\w.-]|[\w*-]*\.test\.mjs(?:\s|$))/i;
const HARNESS_CODE = /^\.playdreams\/(?:scripts|hooks)\//;

const TOOL_AUTHORED =
  "is TOOL-AUTHORED (feature-verify-record.mjs / release-verify-record.mjs / ui-baseline.mjs / ui-digest.mjs write it inside the " +
  "runners) — never hand-write it. Run the runner (run-smoke / run-capture / export-*.mjs / jen-verdict.mjs as Jen) instead.";

const TEST_AUTHORED =
  "is written by the test tool alone, never by hand. To record a test run: " +
  "node .playdreams/scripts/test-first.mjs run --feature <ID> --tests <files> -- <test command>.";
/** Who writes the record that `text` names. */
const authored = (text) =>
  /state[\\/]+test-first(?![\w.-])/i.test(text) ? TEST_AUTHORED : TOOL_AUTHORED;

/** Does the command copy, unpack or download a folder's worth of files into var/state? */
function fillsState(cmd, root) {
  try {
    const { trees, dirLost, globs } = shellWriteTargets(cmd);
    return trees.some(
      (t) =>
        t.kind !== "merge" && treeHits(t, root, [STATE, `${STATE}/test-first`], dirLost, globs),
    );
  } catch {
    return false; // unreadable: the checks by name below decide
  }
}

/** Does the command write a document that agents load by themselves? */
function savesLoaded(cmd, root) {
  try {
    const { targets, trees } = shellWriteTargets(cmd);
    const all = [...targets, ...trees.map((t) => t.p), ...bashIoTargets(cmd).writeTargets];
    return all.some((p) => loadedByAgents(relOf(p, root)));
  } catch {
    return true; // unreadable: judged with its text in place
  }
}

const relOf = (p, root) =>
  relative(root, isAbsolute(p) ? resolve(p) : resolve(root, p)).replaceAll("\\", "/");

const TEXT = /\.(?:md|markdown|txt|log|csv|tsv|diff|patch)$/i; // nothing runs one of these
const mayHoldReleaseCode = (p, root) => TEXT.test(p) || HARNESS_CODE.test(relOf(p, root));
const releaseCodeIn = (file) => ({
  block: true,
  reason: `${file} would write the release record or allow an unchecked build; the record ${TOOL_AUTHORED}`,
});

/** Is the writer identity Jen and only Jen? Reuses the ownership guard's resolver. */
export function jenIdentity(payload, { root = process.cwd(), track } = {}) {
  const w =
    track != null
      ? { tracks: [track].flat(), source: "injected" }
      : resolveWriters(payload ?? {}, { root });
  const ok = w.tracks.length > 0 && w.tracks.every((t) => t === "jen");
  return { ok, tracks: w.tracks, source: w.source };
}

const RECORD =
  "only the harness's own tools write this record, unless the user decides otherwise: they run the command " +
  "with the `!` prefix, or change the file in their own editor.";
const VERDICT =
  "the art verdict is Jen's to record, unless the user decides otherwise: they run the command with the `!` prefix.";

/** Every refusal opens with the user's own step; what the agent can do instead follows. */
export function decide(payload, options) {
  // The art-only install has no self-unlock-guard, which gives this refusal first elsewhere.
  const over = harnessFilesRefusal(payload);
  if (over) return { block: true, reason: over };
  const d = verdict(payload, options);
  if (!d.block || /^BLOCKED/.test(d.reason)) return d;
  const step = d.jenOnly ? VERDICT : RECORD;
  return { ...d, reason: `BLOCKED (art-record-guard): ${step}\nAgent: ${d.reason}` };
}

function verdict(payload, { root = process.cwd(), track } = {}) {
  // The knowledge outbox is hook-authored the same way (lesson-journal-guard.mjs).
  const journal = journalRefusal(payload, { root });
  if (journal) return { block: true, reason: journal };
  const ti = payload?.tool_input ?? {};
  const tool = payload?.tool_name ?? "";
  const filePath = ti.file_path ?? ti.notebook_path;
  if (filePath) {
    if (isProtectedPath(filePath) || isProtectedPath(resolve(payload.cwd || root, filePath)))
      return {
        block: true,
        reason: `${relOf(filePath, root)} ${authored(resolve(root, filePath))}`,
      };
    const edits = Array.isArray(ti.edits) ? ti.edits.map((e) => e?.new_string ?? "") : [];
    const text = [ti.content, ti.new_string, ti.new_source, ...edits].join("\n");
    const rel = relOf(filePath, root);
    if (WRITER_API.test(text) && !isNote(rel) && !HARNESS_CODE.test(rel))
      return {
        block: true,
        reason: `${relOf(filePath, root)} would call the verify-record writer API outside the harness — the art/verify records ${TOOL_AUTHORED}`,
      };
    if (RELEASE_CODE.test(text) && !mayHoldReleaseCode(filePath, root)) return releaseCodeIn(rel);
    return { block: false };
  }
  if ((tool !== "Bash" && tool !== "PowerShell") || typeof ti.command !== "string")
    return { block: false };
  const saved = savedTexts(ti.command, tool)
    .filter(({ text }) => RELEASE_CODE.test(text))
    .flatMap(({ files }) => files)
    .find((p) => !mayHoldReleaseCode(p, root));
  if (saved) return releaseCodeIn(relOf(saved, root));
  // A document that agents load is no note: its text is not cut out below.
  if (WRITER_API.test(ti.command) && savesLoaded(ti.command, root))
    return shellVerdict(payload, { root, track });
  return judgeShapes((p) => shellVerdict(p, { root, track }), payload, { plain: true });
}

function shellVerdict(payload, { root, track }) {
  const cmd = payload.tool_input.command;
  const write = recordWrite(payload, payload.cwd || root);
  if (write) return { block: true, reason: `${write} ${authored(`${write} ${cmd}`)}` };
  if (/\bvar\b/.test(cmd) && fillsState(cmd, payload.cwd || root))
    return {
      block: true,
      reason: `this command fills ${STATE} with files it does not name; a record there ${authored(cmd)}`,
    };
  if (PROTECTED_RE.test(cmd) && GIT_READ.test(cmd) && REDIRECT.test(cmd))
    return {
      block: true,
      reason: `this git read sends a verify-state file's content into a file (redirect); the file ${TOOL_AUTHORED}`,
    };
  if (partTexts(cmd).some((c) => PROTECTED_STEM.test(c) && ONE_LINER.test(c)))
    return {
      block: true,
      reason: `this interpreter one-liner names the verify state; the file ${authored(cmd)}`,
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
        jenOnly: true,
        reason:
          `jen-verdict.mjs records Jen's art verdict and may only be run BY Jen — the writer identity here is ` +
          `[${id.tracks.join(", ") || "none"}] (from ${id.source}). Dispatch the jen agent (or adopt /jen) to judge the ` +
          "capture and record the verdict; the orchestrator never records it on her behalf.",
      };
  }
  return { block: false };
}
