// THE KNOWLEDGE OUTBOX IS HOOK-AUTHORED. The outbox (what leaves the project, upgrade rows
// included) is the only route out of a project, and only the hook processes append to it — the
// automatic apply at Stop (lesson-offer.mjs applyStaged), the telemetry sweep and the proof-upgrade
// writer — through Node, never through a tool call.
//
// Routed by art-record-guard.mjs (pretool-dispatch: Write/Edit/MultiEdit, NotebookEdit,
// Bash/PowerShell). It denies a WRITE, never a mention:
// - a Write/Edit/MultiEdit/NotebookEdit whose target is the outbox (tmp siblings too);
// - a Write/Edit of a RUNNABLE file (code, a shebang-less extensionless script, a notebook) whose
//   new content calls a writer function (applyStaged / appendUpgrade), or pairs a file-write API
//   with the outbox path (named, or assembled from quoted segments) — unless the file is one of
//   WRITER_FILES (the tracked files that already do; a test pins the list to the tree);
// - a shell command whose write target is the outbox: a redirect, a cp/mv/install/ln destination,
//   tee/rm/truncate/dd/sed -i or a PowerShell write cmdlet / .NET file API on it, the path assembled
//   from parts next to a write cmdlet, or an interpreter run that pairs a write API with the path;
// - an interpreter one-liner that calls a writer function.
// Prose and data files, reading the outbox, read-only interpreter runs that merely NAME the outbox
// or its writers, and running harness scripts by path stay allowed.
//
// A GUARDRAIL, NOT A TRUST BOUNDARY: detection is spelling-based, so a path built from split
// fragments, a variable-held path, or a script run from a prose extension is not seen. The send
// path does not rely on it — every row needs a hook-written provenance entry and a matching local
// lesson before it leaves (telemetry-knowledge.mjs), and the owner reviews every row centrally.
// Pure: regexes over the payload, no file reads, no spawns.
import { basename, isAbsolute, relative, resolve } from "node:path";
import { bashIoTargets } from "./bash-io-targets.mjs";

export const JOURNALS = [".playdreams/var/knowledge/outbox.jsonl"];
const JOURNAL_PATH = /(?:^|\/)knowledge\/outbox\.jsonl(?:\.[^/]*)?$/i;
const NAMED = /knowledge[\\/]+outbox\.jsonl/i;
const STEM_FILE = /\boutbox\.jsonl\b/i;
// The outbox path split into parts: its directory word and its file stem both appear.
const SPLIT = (s) => /knowledge/i.test(s) && /\boutbox\b/i.test(s);
// The same, as quoted path segments in source code (a string literal is what builds a path).
const QDIR = /[\\/"'`]knowledge[\\/"'`]/;
const QSTEM = /[\\/"'`]outbox(?:\.jsonl)?["'`]/;
// A CALL (or an import binding) of a writer function — a bare mention in prose is not one.
const WRITER_USE = /\b(?:applyStaged|appendUpgrade)\s*[(,}]/;
// File-write APIs in code: Node/Bun/Deno, Python/Ruby/Perl open modes, copy/rename.
const WRITE_API =
  /\b(?:append|write)(?:File|TextFile|AllText|AllLines|AllBytes|Text)?(?:Sync)?\s*\(|\bcreateWriteStream\b|\bBun\.write\b|\bcopyFile(?:Sync)?\b|\b(?:rename|cp)(?:Sync)?\s*\(|\bopen(?:Sync)?\s*\([^)]*,\s*['"][rwax+bt]*[wax+][rwax+bt]*['"]|\bopen\s*\(?\s*\w+\s*,\s*['"]\+?>/;
// .NET file APIs and PowerShell write cmdlets.
const PS_WRITE =
  /\[(?:system\.)?io\.(?:file|streamwriter|filestream)\]|\b(?:write|append)all(?:text|lines|bytes)\b|\b(?:streamwriter|filestream|appendtext|createtext|set-content|add-content|out-file|tee-object|new-item|clear-content|sc|ac)\b/i;
const WRITES = (s) => WRITE_API.test(s) || PS_WRITE.test(s);
// Any interpreter invoked as a command word.
const INTERPRETER =
  /(?:^|[\s;&|(`'"])(?:node|nodejs|bun|deno|python[\d.]*|py|pypy[\d.]*|ruby|perl|php|pwsh|powershell|cscript|wscript)(?:\.exe)?(?=[\s"']|$)/i;
// Interpreter one-liners. Node/Python flags are case-sensitive (`grep -E` is not `node -e`), combined
// short flags count (`-pe`, `-Sc`), and the match never crosses a pipe or a command separator.
const ONE_LINER =
  /\b(?:node|bun|deno)(?:\.exe)?\s+(?:[^\s|;&]+\s+)*?(?:-[A-Za-z]*[ep][A-Za-z]*|--eval|--print|--input-type\S*|eval)(?=[\s=]|$)|\b(?:python[\d.]*|py)(?:\.exe)?\s+(?:[^\s|;&]+\s+)*?-[A-Za-z]*c[A-Za-z]*(?=\s|$)/;
const PS_ONE_LINER =
  /\b(?:pwsh|powershell)(?:\.exe)?\b[^\n|;&]*?\s-(?:c|command|encodedcommand|e)\b|\b(?:iex|invoke-expression)\b/i;
// Verbs that mutate EVERY path operand they name.
const MUTATES_ARGS =
  /^(?:sudo\s+)?(?:rm|tee|truncate|dd|ln|sed\s+(?:-\S+\s+)*-i\S*|perl\s+-\S*i\S*|del|erase|ren|robocopy|xcopy|rename-item|remove-item|ri|clear-content|set-content|add-content|out-file|tee-object|new-item|sc|ac|git\s+(?:-\S+\s+)*(?:checkout|restore|stash|reset|apply|mv|rm|switch))\b/i;
// Verbs whose DESTINATION is the last operand (or -Destination / -t).
const COPIES = /^(?:sudo\s+)?(?:cp|mv|install|copy|move|copy-item|move-item|cpi|mi)\b/i;
// Files a Write may only fill with code: runnable extensions, notebooks, extensionless scripts.
const RUNNABLE =
  /\.(?:[cm]?[jt]sx?|py[w]?|sh|bash|zsh|ps1|psm1|rb|pl|pm|php|bat|cmd|vbs|wsf|lua|ipynb)$/i;
// A script argument run by path: the file itself is guarded at Write time, so its name is not a hit.
const SCRIPT_ARG = /(?<=^|\s)[\w./\\:@-]+\.(?:[cm]?[jt]sx?|py|sh|ps1)(?=\s|$)/g;

/** Does this source text write the outbox? (The Write-time content test, and the allowlist pin.) */
const pathIn = (s) => NAMED.test(s) || STEM_FILE.test(s) || (QDIR.test(s) && QSTEM.test(s));
export const writesJournal = (text) => WRITER_USE.test(text) || (WRITES(text) && pathIn(text));

// The tracked code files that legitimately write the outbox or call its writers (pinned to the tree
// by lesson-journal-guard.test.mjs). Adding a writer means adding it here — a reviewed change.
export const WRITER_FILES = [
  ".playdreams/scripts/field-knowledge-writers.test.mjs",
  ".playdreams/scripts/lesson-offer.mjs",
  ".playdreams/scripts/lesson-offer.test.mjs",
  ".playdreams/scripts/lib/agent-lesson-hooks.mjs",
  ".playdreams/scripts/lib/agent-lesson-stage.mjs",
  ".playdreams/scripts/lib/agent-lesson-upgrade.test.mjs",
  ".playdreams/scripts/lib/agent-lesson.fixtures.test.mjs",
  ".playdreams/scripts/lib/knowledge-outbox.mjs",
  ".playdreams/scripts/lib/knowledge-sweep.mjs",
  ".playdreams/scripts/lib/lesson-journal-guard.mjs",
  ".playdreams/scripts/lib/lesson-journal-guard.test.mjs",
];
const WRITER_SET = new Set(WRITER_FILES);

const WHY =
  "is the knowledge outbox, written only by the harness hooks (the automatic apply at Stop, the " +
  "telemetry sweep, the proof-upgrade writer) — never by hand. A hand-written row is a claim no " +
  "agent lesson stands behind. End your message with a `lesson:` line instead; code stages, " +
  "checks and sends it.";

const norm = (p) => String(p).replaceAll("\\", "/");
const relOf = (p, root) => norm(relative(root, isAbsolute(p) ? resolve(p) : resolve(root, p)));
const unquote = (s) => String(s).replace(/^["']|["']$/g, "");
export const isJournalPath = (p) => JOURNAL_PATH.test(norm(unquote(p)));
const isJournalStem = (p) => /(?:^|\/)outbox\.jsonl$/i.test(norm(p));
const runnable = (rel) => RUNNABLE.test(rel) || !basename(rel).includes(".");

function fileRefusal(ti, root) {
  const filePath = ti.file_path ?? ti.notebook_path;
  if (isJournalPath(filePath)) return `${norm(filePath)} ${WHY}`;
  const rel = relOf(filePath, root);
  if (!runnable(rel) || WRITER_SET.has(rel)) return null;
  const edits = Array.isArray(ti.edits) ? ti.edits.map((e) => e?.new_string ?? "") : [];
  const text = [ti.content, ti.new_string, ti.new_source, ...edits].filter(Boolean).join("\n");
  if (writesJournal(text))
    return `${rel} would write the knowledge outbox from a file that is not a known outbox writer; the outbox ${WHY}`;
  return null;
}

/** The copy destination of one command segment: -Destination / -t value, else the last operand. */
function copyDestination(words) {
  for (let i = 1; i < words.length - 1; i++)
    if (/^(?:-destination|-t|--target-directory)$/i.test(words[i])) return words[i + 1];
  const eq = words.find((w) => /^--target-directory=/i.test(w));
  if (eq) return eq.split("=")[1];
  const ops = words.slice(1).filter((w) => !w.startsWith("-"));
  return ops.at(-1) ?? "";
}

/** A segment-level write: a mutating verb naming the outbox, or a copy landing on it. */
function segmentWrites(cmd) {
  for (const raw of cmd.split(/\|\|?|&&?|;|\n/)) {
    const seg = raw.trim();
    if (!seg) continue;
    if (COPIES.test(seg)) {
      const words = seg.split(/\s+/).map(unquote);
      if (isJournalPath(copyDestination(words))) return true;
      continue;
    }
    if (NAMED.test(seg) && (MUTATES_ARGS.test(seg) || PS_WRITE.test(seg))) return true;
  }
  return false;
}

/** The refusal reason for a payload that would hand-write the knowledge outbox, or null. */
export function journalRefusal(payload, { root = process.cwd() } = {}) {
  const ti = payload?.tool_input ?? {};
  const tool = payload?.tool_name ?? "";
  if (ti.file_path ?? ti.notebook_path) return fileRefusal(ti, root);
  if ((tool !== "Bash" && tool !== "PowerShell") || typeof ti.command !== "string") return null;
  const cmd = ti.command;
  const targets = bashIoTargets(cmd).writeTargets;
  const writes = targets.filter(isJournalPath);
  if (writes.length) return `${norm(writes[0])} ${WHY}`;
  if (segmentWrites(cmd))
    return `this command writes the knowledge outbox with a mutating verb or cmdlet; the outbox ${WHY}`;
  // PowerShell cmdlets only run in PowerShell (pwsh -c in Bash is the interpreter rule below).
  const psWrite = tool === "PowerShell" && PS_WRITE.test(cmd);
  // A literally named path was judged per segment above; this is the assembled-path case.
  if (!NAMED.test(cmd) && SPLIT(cmd) && (psWrite || targets.some(isJournalStem)))
    return `this command assembles the knowledge outbox path and writes a file; the outbox ${WHY}`;
  const body = cmd.replace(SCRIPT_ARG, " ");
  if (INTERPRETER.test(cmd) && WRITES(body) && pathIn(body))
    return `this interpreter call writes the knowledge outbox; the outbox ${WHY}`;
  if ((ONE_LINER.test(cmd) || PS_ONE_LINER.test(cmd)) && WRITER_USE.test(cmd))
    return `this interpreter one-liner calls a knowledge outbox writer; the outbox ${WHY}`;
  return null;
}
