// THE CURRENT TURN, FROM THE TRANSCRIPT TAIL — the main session's final assistant text, the files it
// wrote and the agents it dispatched (Task/Agent subagent_type) since the last user message, and that
// user message's text; also each write's text (`writeTexts`) and each shell command (`commands`).
// Reads only the last 256 KB. `ok: false` means the tail could not be read, and callers treat as
// unknown. Never throws.
import nodeFs from "node:fs";

export const TAIL_BYTES = 256 * 1024;
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const DISPATCH_TOOLS = new Set(["Task", "Agent"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const NONE = () => ({
  ok: false,
  text: "",
  writes: [],
  writeTexts: [],
  commands: [],
  dispatches: [],
  userText: "",
});
/** The text a write tool call put in a file: Write content, Edit new_string, MultiEdit edits. */
const writtenText = (i) =>
  [i?.content, i?.new_string, ...(Array.isArray(i?.edits) ? i.edits.map((e) => e?.new_string) : [])]
    .filter((s) => typeof s === "string")
    .join("\n");

function tailLines(path, fsLike) {
  const size = fsLike.statSync(path).size;
  const len = Math.min(size, TAIL_BYTES);
  const fd = fsLike.openSync(path, "r");
  const buf = Buffer.alloc(len);
  try {
    fsLike.readSync(fd, buf, 0, len, size - len);
  } finally {
    fsLike.closeSync(fd);
  }
  const lines = buf.toString("utf8").split("\n");
  if (len < size) lines.shift(); // the first line is a torn fragment
  return lines;
}

const parts = (msg) =>
  Array.isArray(msg?.content) ? msg.content : [{ type: "text", text: msg?.content }];
const textOf = (msg) =>
  parts(msg)
    .filter((p) => p?.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n");

/** A genuine user turn: user-authored text, not a tool result echoed back as a user message. */
function isUserTurn(rec) {
  if (rec?.type !== "user" || !rec.message) return false;
  return parts(rec.message).some((p) => p?.type === "text" && typeof p.text === "string");
}

/** `{ ok, text, writes, dispatches, userText }` for the turn since the last user message. */
export function readTurn(path, { fsLike = nodeFs } = {}) {
  if (typeof path !== "string" || !path) return NONE();
  let recs;
  try {
    recs = [];
    for (const l of tailLines(path, fsLike)) {
      if (!l.trim()) continue;
      try {
        recs.push(JSON.parse(l));
      } catch {
        /* a torn line is skipped */
      }
    }
  } catch {
    return NONE();
  }
  let start = 0;
  let userText = "";
  for (let i = recs.length - 1; i >= 0; i--)
    if (isUserTurn(recs[i])) {
      start = i + 1;
      userText = textOf(recs[i].message);
      break;
    }
  let text = "";
  const writes = [];
  const writeTexts = [];
  const commands = [];
  const dispatches = [];
  for (const rec of recs.slice(start)) {
    if (rec?.type !== "assistant" || !rec.message) continue;
    const t = textOf(rec.message);
    if (t) text = t;
    for (const p of parts(rec.message)) {
      if (p?.type !== "tool_use") continue;
      if (WRITE_TOOLS.has(p.name)) {
        const f = p.input?.file_path ?? p.input?.notebook_path;
        if (typeof f === "string") {
          writes.push(f);
          writeTexts.push({ path: f, text: writtenText(p.input) });
        }
      } else if (DISPATCH_TOOLS.has(p.name))
        dispatches.push(String(p.input?.subagent_type ?? "").toLowerCase());
      else if (SHELL_TOOLS.has(p.name) && typeof p.input?.command === "string")
        commands.push(p.input.command);
    }
  }
  return { ok: true, text, writes, writeTexts, commands, dispatches, userText };
}
