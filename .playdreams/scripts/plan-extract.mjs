// plan-extract — one task's brief out of an implementation plan, byte-exact, for /execute-plan.
//
//   node .playdreams/scripts/plan-extract.mjs <plan.md> --task <N>
//
// Prints the plan's global sections (`## Global Constraints`, `## Interface Contracts`) and the
// task's exact text, each under a header naming its line range. The orchestrator pastes the output
// into the task's dispatch, so the implementer gets the task verbatim without reading the plan file
// and the orchestrator never hand-copies (and silently trims or paraphrases) a task (I138).
//
// A task is a `#…# Task <id>` heading (ids like `2` or `1.10`) through the line before the next
// heading of the same or higher level, outside fenced code. Line endings are preserved: a CRLF plan
// extracts CRLF bytes. Exits via the EXIT contract: unknown task / bad args -> fail, no plan -> absent.
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { isEntrypoint } from "./entrypoint.mjs";
import { guardRunnerCli } from "./lib/runner-cli.mjs";
import { EXIT } from "./verdict.mjs";

const TASK_RE = /^(#{1,6})\s+Task\s+(\d+(?:\.\d+)*)\b/i;
const GLOBAL_RE = /^(#{1,6})\s+(global constraints|interface contracts)\b/i;
// A fence opens on 3+ backticks or tildes; it closes only on a bare run of the SAME char at least
// as long (CommonMark), so a ~~~ inside a ``` block, or a shorter run, stays inside it.
const FENCE_RE = /^\s*(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^(#{1,6})\s/;

const USAGE = "usage: node .playdreams/scripts/plan-extract.mjs <plan.md> --task <N>";

// Lines WITH their terminators, so slices rejoin to the exact source bytes.
function splitKeepEol(text) {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

// Headings outside fenced code: [{ index (0-based), level, line (no EOL) }].
function headings(lines) {
  const out = [];
  let fence = null; // the opening run while inside a fence
  lines.forEach((raw, index) => {
    const line = raw.replace(/\r?\n$/, "");
    const f = FENCE_RE.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
      return;
    }
    if (f) {
      fence = f[1];
      return;
    }
    const m = HEADING_RE.exec(line);
    if (m) out.push({ index, level: m[1].length, line });
  });
  return out;
}

function section(lines, heads, at) {
  const h = heads[at];
  const next = heads.slice(at + 1).find((n) => n.level <= h.level);
  const endIdx = next ? next.index : lines.length; // exclusive
  return {
    start: h.index + 1,
    end: endIdx,
    text: lines.slice(h.index, endIdx).join(""),
  };
}

export function listTasks(text) {
  const lines = splitKeepEol(text);
  const heads = headings(lines);
  const tasks = [];
  heads.forEach((h, at) => {
    const m = TASK_RE.exec(h.line);
    if (m) tasks.push({ id: m[2], heading: h.line, ...section(lines, heads, at) });
  });
  return tasks;
}

function globalSection(lines, heads, name) {
  const at = heads.findIndex((h) => GLOBAL_RE.exec(h.line)?.[2].toLowerCase() === name);
  return at === -1 ? null : section(lines, heads, at);
}

// Pure: { ok, task, constraints, contracts } or { ok: false, error }.
export function extractTask(text, id) {
  const tasks = listTasks(text);
  const hits = tasks.filter((t) => t.id === String(id));
  if (hits.length === 0) {
    const ids = tasks.map((t) => t.id).join(", ") || "none";
    return { ok: false, error: `task ${id} not found in plan (tasks: ${ids})` };
  }
  if (hits.length > 1) {
    const at = hits.map((t) => `line ${t.start}`).join(", ");
    return { ok: false, error: `task ${id} is ambiguous — ${hits.length} headings (${at})` };
  }
  const lines = splitKeepEol(text);
  const heads = headings(lines);
  return {
    ok: true,
    task: hits[0],
    constraints: globalSection(lines, heads, "global constraints"),
    contracts: globalSection(lines, heads, "interface contracts"),
  };
}

function block(label, planPath, sec, eol) {
  if (!sec) return `===== ${label} — none in ${planPath} =====${eol}`;
  const body = /\n$/.test(sec.text) ? sec.text : `${sec.text}${eol}`;
  return `===== ${label} — ${planPath} lines ${sec.start}-${sec.end} =====${eol}${body}`;
}

export function formatExtract(planPath, id, r, eol = "\n") {
  const parts = [block("GLOBAL CONSTRAINTS", planPath, r.constraints, eol)];
  if (r.contracts) parts.push(block("INTERFACE CONTRACTS", planPath, r.contracts, eol));
  // The task comes last and unpadded, so the output ENDS with the task's exact bytes.
  parts.push(`===== TASK ${id} — ${planPath} lines ${r.task.start}-${r.task.end} =====${eol}`);
  return parts.join("") + r.task.text;
}

export function runCli(argv) {
  const args = guardRunnerCli(argv, { usage: USAGE, values: ["task"] });
  if (args.help || args.error) return;
  const planPath = args.positional[0];
  const id = args.flags.task;
  if (!planPath || !id || args.positional.length > 1) {
    console.error(USAGE);
    process.exit(EXIT.fail);
  }
  if (!existsSync(planPath)) {
    console.error(`plan not found: ${planPath}`);
    process.exit(EXIT.absent);
  }
  const text = readFileSync(planPath, "utf8");
  const r = extractTask(text, id);
  if (!r.ok) {
    console.error(r.error);
    process.exit(EXIT.fail);
  }
  process.stdout.write(formatExtract(planPath, id, r, text.includes("\r\n") ? "\r\n" : "\n"));
}

if (isEntrypoint(import.meta.url)) runCli(process.argv.slice(2));
