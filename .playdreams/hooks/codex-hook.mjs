// THE ONE HOOK OF A CODEX PROJECT. Codex starts it for every event in .codex/hooks.json
// (lib/codex-target.mjs). It turns the event into the one our checks read, starts the check as a
// program of its own and hands back the answer. The checks are the same files as on Codex.
// Recorded with Codex 0.179.0 (scripts/__fixtures__/codex-events/events.json):
//   - a shell command arrives as "Bash", also on Windows, where PowerShell runs it
//   - a change to files arrives as apply_patch, the whole patch in tool_input.command
//   - a child agent starts with <prefix>spawn_agent, and the hooks run inside the child too
//   - hooks run outside the sandbox. SessionEnd is not reliable: nothing here may need it
// Before a tool, anything that goes wrong refuses the call: a failed check here, a crash of this file
// through `onFailure: "block"`. The other events only record, and never stop the session.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { familyTierOf } from "../scripts/lib/codex-families.mjs";
import { patchFiles } from "../scripts/lib/codex-patch.mjs";
import { spawn } from "../scripts/lib/env-child.mjs";
import { CODEX_RECEIPTS } from "../scripts/lib/host.mjs";
import { HARNESS_ROOT } from "../scripts/paths.mjs";
import { guardErrorReason, MALFORMED, readStdinJson, writeDeny } from "./hook-io.mjs";
import { CHECKS, forCodex, listFor } from "./lib/codex-checks.mjs";

const CHECK_MS = 25_000; // inside the 30 s that Codex gives this program
const AT_ONCE = 6;

/**
 * The model of a child start, for the reviewer floor (hooks/feature-dispatch-gate.mjs). A child without
 * a model has the session's own, so it is never weaker than who wrote the work: `rank` "same".
 * Another model has the rank of its family (lib/codex-families.mjs), an unknown one none.
 */
function childModel(asked, session) {
  const model = asked || session;
  if (!model) return {};
  if (model === session) return { model, rank: "same" };
  const family = familyTierOf(model);
  return { model, rank: family?.known ? family.tier : "unknown" };
}

/** The events our checks read, for one of Codex; [] when none of them looks at it. { refuse } stops it. */
export function translate(
  event,
  { platform = process.platform, present = existsSync, list = "web" } = {},
) {
  const tool = String(event.tool_name ?? "");
  if (tool === "apply_patch") {
    if (event.hook_event_name !== "PreToolUse") return [];
    const files = patchFiles(event.tool_input?.command);
    if (!files.length) return { refuse: "the patch names no file that can be read" };
    if (list === "whole") return [event]; // codex-patch-checks.mjs reads the whole patch
    const at = (p) => (isAbsolute(p) ? p : resolve(event.cwd ?? HARNESS_ROOT, p));
    // A new key file is allowed, as on Codex; "adding" one that is there replaces it.
    const asked = files.filter((f) => !f.isNew || present(at(f.path))).map((f) => f.path);
    return [...new Set(asked)].map((file_path) => ({
      ...event,
      tool_name: "Edit",
      tool_input: { file_path },
    }));
  }
  if (tool === "Bash") return [{ ...event, tool_name: platform === "win32" ? "PowerShell" : tool }];
  if (tool.endsWith("spawn_agent")) {
    const { agent_type, task_name, message, model } = event.tool_input ?? {};
    const tool_input = {
      subagent_type: agent_type ?? "default",
      description: task_name ?? "",
      prompt: message ?? "",
      ...childModel(model, event.model),
    };
    // The answer comes when the child has started, not when it is done.
    const tool_response = { status: "launched", content: event.tool_response };
    return [{ ...event, tool_name: "Agent", tool_input, tool_response }];
  }
  return [event];
}

/** Starts one of our programs with the event → { status, stdout }. status null: it was stopped. */
function startCheck(file, event, root) {
  const env = { ...process.env, HARNESS_PROJECT_DIR: root, PLAYDREAMS_HOST: "codex" };
  return new Promise((done) => {
    const opts = { cwd: root, env, harnessChild: true, stdio: ["pipe", "pipe", "ignore"] };
    const child = spawn(process.execPath, [join(HARNESS_ROOT, ".playdreams/hooks", file)], opts);
    let stdout = "";
    const timer = setTimeout(() => child.kill(), CHECK_MS);
    const end = (status) => {
      clearTimeout(timer);
      done({ status, stdout });
    };
    child.stdout.setEncoding("utf8").on("data", (d) => {
      stdout += d;
    });
    child.stdin.on("error", () => {}); // it ended without reading
    child.on("error", () => end(null));
    child.on("close", end);
    child.stdin.end(JSON.stringify(event));
  });
}

/**
 * One check's answer before a tool: { deny } | { notice } | {}. A changed input is dropped: Codex takes
 * it only together with "allow", which would skip the user's own yes.
 */
export function answerOf(file, { status, stdout }) {
  const broken = { deny: guardErrorReason(file.replace(/\.mjs$/, "")) };
  if (status !== 0) return broken;
  if (!stdout.trim()) return {};
  try {
    const out = JSON.parse(stdout);
    const said = out.hookSpecificOutput ?? {};
    if (said.permissionDecision === "deny") return { deny: String(said.permissionDecisionReason) };
    const notice = out.systemMessage ?? said.additionalContext;
    return notice ? { notice: String(notice) } : {};
  } catch {
    return broken;
  }
}

async function inTurns(jobs, run) {
  const out = [];
  for (let i = 0; i < jobs.length; i += AT_ONCE)
    out.push(...(await Promise.all(jobs.slice(i, i + AT_ONCE).map(run))));
  return out;
}

/**
 * Why this patch may not run, or null: it adds, changes, deletes or moves one of the harness's own
 * scripts or checks. The same refusal as for Write and Edit on Codex (lib/harness-files.mjs).
 */
async function harnessPatch(event) {
  if (event.tool_name !== "apply_patch") return null;
  const files = patchFiles(event.tool_input?.command);
  if (!files.some((f) => /scripts|hooks/i.test(`${f.path} ${event.cwd}`))) return null;
  const { harnessFilesRefusal } = await import("./lib/harness-files.mjs");
  const why = ({ path }) =>
    harnessFilesRefusal({ ...event, tool_name: "Edit", tool_input: { file_path: path } });
  return files.map(why).find(Boolean) ?? null;
}

/**
 * The text for a session's start as JSON: Codex drops plain text that begins with `[` or `{`. After a
 * compaction the memory of an adopted persona comes again (lib/memory-adopted.mjs).
 */
async function startAnswer(out, event, root) {
  let answer = {};
  let context = out.trim();
  try {
    const json = JSON.parse(out);
    if (json && typeof json === "object" && !Array.isArray(json)) {
      answer = json;
      context = json.hookSpecificOutput?.additionalContext ?? "";
    }
  } catch {
    /* plain text */
  }
  if (event.source === "compact") {
    const { afterCompact } = await import("../scripts/lib/memory-adopted.mjs");
    const memory = await afterCompact(event, { root, beside: context.length + 2 });
    context = [context, memory].filter(Boolean).join("\n\n");
  }
  if (context)
    answer.hookSpecificOutput = { hookEventName: "SessionStart", additionalContext: context };
  return Object.keys(answer).length ? { text: JSON.stringify(answer) } : {};
}

// What Codex takes after these events is one JSON object; a plain report is for Codex's screen.
const JSON_ONLY = new Set(["Stop", "SubagentStart", "SubagentStop", "UserPromptSubmit"]);
async function said(event, results, root) {
  const kind = event.hook_event_name;
  const out = results.map((r) => r.stdout ?? "").join("");
  if (kind === "SessionStart") return startAnswer(out, event, root);
  if (!JSON_ONLY.has(kind) || !out.trim()) return {};
  try {
    const answer = JSON.parse(out);
    for (const k of ["reason", "systemMessage"]) if (answer[k]) answer[k] = forCodex(answer[k]);
    return { text: JSON.stringify(answer) };
  } catch {
    return {}; // it only records, or it failed: the session goes on
  }
}

/** The whole event → { deny } | { notice } | { text } | {}. `start` is a test seam. */
export async function handle(event, { root = HARNESS_ROOT, start = startCheck, ...how } = {}) {
  const kind = event.hook_event_name;
  const before = kind === "PreToolUse";
  const list = listFor(root);
  const checks = Object.hasOwn(CHECKS[list], kind) ? CHECKS[list][kind] : [];
  const events = checks.length ? translate(event, { list, ...how }) : [];
  if (events.refuse) return { deny: forCodex(guardErrorReason("codex-hook", events.refuse)) };
  const own = before ? await harnessPatch(event) : null;
  if (own) return { deny: forCodex(own) };
  const jobs = events.flatMap((e) =>
    checks.filter((c) => !c.tools || c.tools.test(e.tool_name)).map((c) => ({ file: c.file, e })),
  );
  const results = await inTurns(jobs, ({ file, e }) => start(file, e, root));
  if (!before) return said(event, results, root);
  const answers = results.map((r, i) => answerOf(jobs[i].file, r));
  const denied = answers.find((a) => a.deny);
  if (denied) return { deny: forCodex(denied.deny) };
  const notice = [...new Set(answers.flatMap((a) => a.notice ?? []))].join("\n");
  return notice ? { notice: forCodex(notice) } : {};
}

/** Notes that this kind of event reached us; harness-status.mjs shows it. Never throws. */
export function writeReceipt(event, root = HARNESS_ROOT, now = new Date()) {
  const file = join(root, CODEX_RECEIPTS);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    let all = {};
    try {
      all = JSON.parse(readFileSync(file, "utf8")) ?? {};
    } catch {
      /* the first one, or damaged: start again */
    }
    all[event.hook_event_name] = { at: now.toISOString(), session: event.session_id ?? null };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`);
    renameSync(tmp, file);
  } catch {
    rmSync(tmp, { force: true }); // two at once on Windows: the other one's note is there
  }
}

if (isEntrypoint(import.meta.url)) {
  const event = await readStdinJson();
  if (event?.[MALFORMED] || typeof event?.hook_event_name !== "string") {
    // Before a tool this refuses the call (onFailure). Elsewhere Codex only reports it.
    console.error("[playdreams] codex-hook: the event could not be read");
    process.exit(1);
  }
  if (Object.hasOwn(CHECKS.whole, event.hook_event_name)) writeReceipt(event);
  const { deny, notice, text } = await handle(event);
  if (deny) writeDeny(deny);
  else if (notice) process.stdout.write(JSON.stringify({ systemMessage: notice }));
  else if (text) process.stdout.write(text);
}
