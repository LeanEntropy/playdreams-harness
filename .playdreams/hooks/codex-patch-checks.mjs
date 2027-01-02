// PreToolUse(apply_patch) in a Codex project that is not a web project (lib/codex-checks.mjs lists it).
// Codex changes files with one patch, Codex with Write and Edit. This runs the same checks as
// pretool-dispatch.mjs for every file of the patch, each in the form it was written for:
//   - key files first, by name alone, before any file is opened
//   - a new file is a Write
//   - a change is an Edit whose new text is the patch's lines, as Codex's Edit shows them. The
//     checks that read or compare a whole file (WHOLE_TEXT) get a Write with the text after the patch
//   - a deleted file, or the old name of a moved one, meets only the checks that protect files
// A patch that cannot be rebuilt is refused only when one of WHOLE_TEXT could refuse the file.
import nodeFs from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { NOT_THERE, patchFiles, readPatch } from "../scripts/lib/codex-patch.mjs";
import {
  guardErrorReason,
  logHookGateBlock,
  readStdinJson,
  stampHookLiveness,
  writeDeny,
  writeNotice,
} from "./hook-io.mjs";
import { checksFor, dispatch } from "./pretool-dispatch.mjs";
import { decide as validateGdscript } from "./validate-gdscript.mjs";

const KEY_FILES = "block-secret-reads";
const WHOLE_TEXT = new Set([
  "budget-guard",
  "validate-gdscript",
  "export-presets-lint",
  "web-decidable-rules",
]);
/** They protect a file from being changed at all: a delete meets these and no other. */
export const PROTECTS = new Set([
  "studio-secret-gate",
  "budget-guard",
  "release-guard",
  "self-unlock-guard",
  "builder-isolation",
  "guard-generated",
  "art-record-guard",
  "compat-policy-guard",
  "contract-guard",
  "ownership-guard",
]);
/** They refuse nothing and note a change, so they run last, when the whole patch may go on. */
export const RECORDS = new Set(["art-actor-gate", "domain-write-check"]);

/** Could a check that needs the whole text refuse this file? The other two of WHOLE_TEXT only warn. */
const needsText = (p) =>
  /\.gd$|(?:^|\/)\.playdreams\/config\.json$|(?:^|\/)package\.json$/i.test(p);

const unreadable = (path, problem) =>
  "BLOCKED (codex-patch): nothing was changed, because the checks could not work out what this patch " +
  `makes of ${path}: ${problem}.\n` +
  "Agent: read that file again and send a new patch for it alone, with its present lines around the " +
  "change. If that is refused too, ask the user to make this change in their editor.";

/** The disk, but with `path` as it was before the patch: a moved file is compared with itself. */
const asBefore = ({ path, before }) => ({
  ...nodeFs,
  readFileSync(p, ...rest) {
    if (resolve(String(p)) !== resolve(path)) return nodeFs.readFileSync(p, ...rest);
    if (before === null) throw Object.assign(new Error("no such file"), { code: "ENOENT" });
    return before;
  },
});

/** The call that the checks see for one file of the patch, and the checks for it. */
function jobFor(event, file) {
  const call = (tool_name, more) => ({
    ...event,
    tool_name,
    tool_input: { file_path: file.path, ...more },
  });
  const gone = file.kind === "delete";
  const payload =
    file.kind === "add"
      ? call("Write", { content: file.after })
      : call("Edit", { new_string: gone ? "" : file.added });
  // Spend limits that go with their file are limits turned off.
  const whole = call("Write", { content: gone ? "{}" : file.after });
  const checks = checksFor(payload)
    .filter((c) => c.name !== KEY_FILES && (!gone || PROTECTS.has(c.name)))
    .filter((c) => !file.problem || !WHOLE_TEXT.has(c.name))
    .map((c) => {
      if (c.name === "validate-gdscript")
        return { ...c, run: () => validateGdscript(whole, { fs: asBefore(file) }) };
      return WHOLE_TEXT.has(c.name) ? { ...c, run: () => c.run(whole) } : c;
    });
  return { file, payload, checks };
}

function readFile(path) {
  try {
    return nodeFs.readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/** One patch → { block: true, message, file, telemetryGate? } or { block: false, notices }. */
export function judge(event) {
  const cwd = event.cwd ?? process.cwd();
  const patch = event.tool_input?.command;
  for (const { path, isNew } of patchFiles(patch)) {
    const file_path = isAbsolute(path) ? path : resolve(cwd, path);
    // A new key file is allowed, as on Codex; "adding" one that is there replaces it.
    if (isNew && !nodeFs.existsSync(file_path)) continue;
    const payload = { ...event, tool_name: "Edit", tool_input: { file_path } };
    const first = checksFor(payload).filter((c) => c.name === KEY_FILES);
    const r = dispatch(payload, first);
    if (r.block) return { ...r, file: path };
  }
  const jobs = readPatch(patch, { cwd, readFile }).map((file) => jobFor(event, file));
  const run = (job, records) =>
    dispatch(
      job.payload,
      job.checks.filter((c) => RECORDS.has(c.name) === records),
    );
  const notices = [];
  for (const job of jobs) {
    const { path, problem } = job.file;
    const r = run(job, false);
    if (r.block) return { ...r, file: path };
    // A file that is not there: Codex says so itself and changes nothing.
    if (problem && problem !== NOT_THERE && needsText(path))
      return { block: true, message: unreadable(path, problem), file: path };
    notices.push(...(r.notices ?? []));
  }
  for (const job of jobs) run(job, true);
  return { block: false, notices: [...new Set(notices)] };
}

if (isEntrypoint(import.meta.url)) {
  try {
    const event = await readStdinJson();
    await stampHookLiveness("PreToolUse");
    const r = judge(event);
    if (r.block) {
      if (r.telemetryGate) await logHookGateBlock(r.telemetryGate, r.file);
      const named = r.message.includes(basename(r.file));
      writeDeny(named ? r.message : `${r.message}\nThe file: ${r.file}`);
    } else if (r.notices.length) writeNotice(r.notices.join("\n"));
  } catch {
    writeDeny(guardErrorReason("codex-patch-checks"));
  }
  process.exit(0);
}
