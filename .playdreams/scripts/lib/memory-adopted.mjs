// MEMORY FOR A PERSONA ADOPTED IN THE MAIN SESSION ($civi, $jen, $dani). No SubagentStart fires there, so:
//   adopt     prints the block once (standing rules, general entries, what fits a task) and notes the role
//   onPrompt  (UserPromptSubmit) adds the entries that fit a new task and were not given yet
//   afterCompact  gives the block again: a compaction drops what was given
// One small file per session in var/state/memory-adopted/ (gitignored). `$orchestrator` ends it.
// Node builtins at the top: onPrompt runs on every prompt and loads the rest only when a role is
// adopted. The hook entries never throw.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STATE_DIR } from "../paths.mjs";

export const ADOPTED_DIR = `${STATE_DIR}/memory-adopted`;
/** The most one prompt adds. */
export const PROMPT_CEILING = 2500;
const KEEP_MS = 14 * 24 * 3600_000;
const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;
// `$jen ...`, or `[$jen](<path>) ...` from the Codex app.
const COMMAND_RE = /^\s*(?:\$([a-z][a-z0-9-]*)(?=\s|$)|\[\$([a-z][a-z0-9-]*)\]\([^)]*\))/;

const fileOf = (root, session) => join(root, ADOPTED_DIR, `${session}.json`);

/** `{ role, given: [ids] }` of a session, or null. */
export function readAdopted(root, session) {
  if (!SESSION_RE.test(String(session ?? ""))) return null;
  try {
    const s = JSON.parse(readFileSync(fileOf(root, session), "utf8"));
    return typeof s?.role === "string" && Array.isArray(s.given) ? s : null;
  } catch {
    return null;
  }
}

function save(root, session, state) {
  if (!SESSION_RE.test(String(session ?? ""))) return;
  try {
    const dir = join(root, ADOPTED_DIR);
    mkdirSync(dir, { recursive: true });
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (Date.now() - statSync(p).mtimeMs > KEEP_MS) rmSync(p, { force: true });
    }
    writeFileSync(fileOf(root, session), JSON.stringify(state));
  } catch {
    /* a read-only session: the memory is still printed, only not noted as given */
  }
}

export function release(root, session) {
  if (SESSION_RE.test(String(session ?? ""))) rmSync(fileOf(root, session), { force: true });
}

/**
 * The full block for `role` ("" when the project has nothing for it yet), noted as given to `session` (none known: only printed). `beside` is the
 * length of the text it is delivered with, `keep` keeps what this session's prompts already gave.
 */
export async function adopt(root, role, { session = null, task = [], beside = 0, keep } = {}) {
  const { gatherSources } = await import("../memory-replay.mjs");
  const { EMPTY_BODY } = await import("./memory-block.mjs");
  const { DELIVERY_LIMIT } = await import("./subagent-delivery.mjs");
  // A project may keep its own older memory-replay.mjs, whose block has no `ids`.
  const r = gatherSources(role, { root, task, space: DELIVERY_LIMIT - beside });
  const before = keep ? readAdopted(root, session) : null;
  const had = before?.role === role ? before.given : [];
  save(root, session, { role, given: [...new Set([...had, ...(r.ids ?? [])])] });
  return r.block.includes(`\n${EMPTY_BODY}\n`) ? "" : r.block;
}

/** The entries of `role` that fit `task` beyond `given`: `{ text, ids }`; text "" when there are none. */
export async function moreFor(root, role, task, given = []) {
  const { chooseMemory } = await import("./memory-choose.mjs");
  const { buildBlock } = await import("./memory-block.mjs");
  const { matched } = task.length ? chooseMemory(root, role, { task, skip: given }) : {};
  if (!matched?.length) return { text: "", ids: [] };
  const r = buildBlock({ role, matched, ceiling: PROMPT_CEILING });
  return { text: r.block, ids: r.ids };
}

async function personas() {
  const { MEMORY_ROLES } = await import("./agent-memory.mjs");
  const { personaIds } = await import("./roles.mjs");
  return personaIds().filter((id) => Object.hasOwn(MEMORY_ROLES, id));
}

/** UserPromptSubmit: the memory this prompt adds, or "". */
export async function onPrompt(payload, { root }) {
  try {
    const session = payload?.session_id;
    const prompt = String(payload?.prompt ?? "");
    const said = COMMAND_RE.exec(prompt);
    const command = said?.[1] ?? said?.[2];
    if (command === "orchestrator") {
      release(root, session);
      return "";
    }
    let state = readAdopted(root, session);
    if (command && command !== state?.role && (await personas()).includes(command)) {
      state = { role: command, given: [] }; // the skill's own text has the block printed
      save(root, session, state);
    }
    if (!state) return "";
    const task = await words(command ? prompt.replace(COMMAND_RE, "") : prompt);
    const { text, ids } = await moreFor(root, state.role, task, state.given);
    if (ids.length) save(root, session, { ...state, given: [...state.given, ...ids] });
    return text;
  } catch {
    return "";
  }
}
async function words(prompt) {
  return (await import("./memory-select.mjs")).taskOf({ prompt });
}

/** SessionStart after a compaction: the adopted role's block again, or "". */
export async function afterCompact(payload, { root, beside = 0 }) {
  try {
    const state = payload?.source === "compact" ? readAdopted(root, payload?.session_id) : null;
    return state ? await adopt(root, state.role, { session: payload.session_id, beside }) : "";
  } catch {
    return "";
  }
}
