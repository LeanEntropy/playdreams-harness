// Reads one patch of Codex's apply_patch tool: which files it names, and what each file holds after it.
// Follows Codex 0.179.0 (codex-rs/apply-patch: streaming_parser.rs, file_update.rs, seek_sequence.rs),
// checked against files that Codex wrote (codex-patch.test.mjs). Reads through `readFile`, writes nothing.
import { isAbsolute, resolve } from "node:path";

/** The `problem` of a file that a patch changes although it does not exist. */
export const NOT_THERE = "it is not there";
const FILE_LINE = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/;

/**
 * The steps of a patch, in order: { kind: "add" | "change" | "delete", path, to?, lines? | chunks? }.
 * Spaces before a file line count for nothing, except inside a changed file: there a line that starts
 * with a space is the file's own text.
 */
export function patchSteps(patch) {
  const steps = [];
  let step = null;
  let chunk = null;
  const open = (context = null) => {
    chunk = { context, rows: [], atEnd: false };
    step.chunks.push(chunk);
  };
  for (const raw of String(patch ?? "").split("\n")) {
    const line = raw.replace(/\r$/, "");
    const changing = step?.kind === "change";
    const m = FILE_LINE.exec(changing ? line.trimEnd() : line.trim());
    if (m) {
      const path = m[2].trim();
      if (m[1] === "Move to") {
        if (changing) step.to = path;
        else steps.push({ kind: "change", path, chunks: [] }); // out of place: at least its name counts
        continue;
      }
      const kind = { "Add File": "add", "Update File": "change", "Delete File": "delete" }[m[1]];
      step = { kind, path, ...(kind === "add" ? { lines: [] } : {}) };
      if (kind === "change") step.chunks = [];
      steps.push(step);
      chunk = null;
    } else if (step?.kind === "add" && line.startsWith("+")) step.lines.push(line.slice(1));
    else if (changing) {
      if (/^@@(?: |$)/.test(line)) open(line.slice(3).trimEnd() || null);
      else if (line.trimEnd() === "*** End of File") {
        if (chunk) chunk.atEnd = true;
      } else if (/^\*\*\* /.test(line)) chunk = null;
      else if (line === "" || /^[ +-]/.test(line)) {
        if (!chunk) open();
        chunk.rows.push([line[0] ?? " ", line.slice(1)]);
      }
    }
  }
  return steps;
}

/** Every file name in the patch, both ends of a move: [{ path, isNew }]. */
export const patchFiles = (patch) =>
  patchSteps(patch).flatMap((s) => [
    { path: s.path, isNew: s.kind === "add" },
    ...(s.to ? [{ path: s.to, isNew: false }] : []),
  ]);

const oldOf = (rows) => rows.filter(([sign]) => sign !== "+").map(([, text]) => text);
const newOf = (rows) => rows.filter(([sign]) => sign !== "-").map(([, text]) => text);

// Not trim(): that also takes the byte order mark, and Codex does not.
const trimEnd = (s) => s.replace(/[^\S\uFEFF]+$/, "");
const trim = (s) => trimEnd(s).replace(/^[^\S\uFEFF]+/, "");
const PLAIN = [
  [/[\u2010-\u2015\u2212]/g, "-"],
  [/[\u2018-\u201B]/g, "'"],
  [/[\u201C-\u201F]/g, '"'],
  [/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " "],
];
const LOOKS = [
  (s) => s,
  trimEnd,
  trim,
  (s) => PLAIN.reduce((t, [from, to]) => t.replace(from, () => to), trim(s)),
];

/** Where `want` stands in `lines` from `from` on, as strictly as possible; -1 when nowhere. */
function seek(lines, want, from, atEnd) {
  if (!want.length) return from;
  const last = lines.length - want.length;
  for (const look of LOOKS)
    for (let i = atEnd ? Math.max(from, last) : from; i <= last; i++)
      if (want.every((w, k) => look(lines[i + k]) === look(w))) return i;
  return -1;
}

/** `text` after the chunks of one step, or null when a chunk's old lines are not in it. */
export function applyChunks(text, chunks) {
  const end = /^[^\n]*\r\n/.test(text) ? "\r" : ""; // new lines end as the first line does
  const lines = text.split("\n"); // a "\r" stays at its line, so an untouched line keeps its bytes
  if (lines.at(-1) === "") lines.pop();
  else lines[lines.length - 1] += end;
  const bare = lines.map((l) => l.replace(/\r$/, ""));
  const edits = [];
  let from = 0;
  for (const c of chunks) {
    if (c.context) {
      const at = seek(bare, [c.context], from, false);
      if (at < 0) return null;
      from = at + 1;
    }
    let { rows } = c;
    if (!oldOf(rows).length) {
      if (rows.length) edits.push({ at: lines.length, drop: 0, rows });
      continue;
    }
    let at = seek(bare, oldOf(rows), from, c.atEnd);
    if (at < 0 && oldOf(rows).at(-1) === "") {
      // The patch counts the empty end of the file as a line.
      const old = rows.findLastIndex(([sign]) => sign !== "+");
      const put = newOf(rows).at(-1) === "" ? rows.findLastIndex(([sign]) => sign !== "-") : -1;
      if (put < 0 && rows[old][0] === " ") rows = rows.with(old, ["+", ""]);
      else rows = rows.filter((_, i) => i !== old && i !== put);
      at = seek(bare, oldOf(rows), from, c.atEnd);
    }
    if (at < 0) return null;
    const drop = oldOf(rows).length;
    edits.push({ at, drop, rows });
    from = at + drop;
  }
  for (const { at, drop, rows } of edits.reverse()) {
    let own = at; // a line of context stays as it is in the file, whatever the patch wrote
    const put = [];
    for (const [sign, line] of rows) {
      if (sign === "+") put.push(line + end);
      else if (sign === " ") put.push(lines[own++]);
      else own++;
    }
    lines.splice(at, drop, ...put);
  }
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/**
 * What the whole patch does, one entry per file, in the order they are named:
 * { path, kind: "add" | "change" | "delete", before, after, added, problem? }. `path` is whole.
 * `before` is the text the file starts from (for a moved file: the text at its old name), null for a
 * new one. `added` holds the new lines of every step with the lines around them, as Codex's Edit
 * shows them. `problem`: `after` is not known.
 * `readFile(path)` returns a text, or null when there is no such file; it may throw.
 */
export function readPatch(patch, { cwd, readFile, platform = process.platform }) {
  const entries = new Map();
  const whole = (p) => (isAbsolute(p) ? resolve(p) : resolve(cwd, p)).replaceAll("\\", "/");
  const entry = (path) => {
    const key = platform === "win32" ? path.toLowerCase() : path;
    if (!entries.has(key)) {
      const e = { path, before: null, after: null, added: [] };
      try {
        e.before = readFile(path);
      } catch (error) {
        e.problem = `it cannot be read (${error.code ?? error.message})`;
      }
      e.after = e.before;
      entries.set(key, e);
    }
    return entries.get(key);
  };
  for (const s of patchSteps(patch)) {
    const e = entry(whole(s.path));
    if (s.kind === "delete") {
      e.after = null;
      e.problem = undefined;
    } else if (s.kind === "add") {
      e.after = s.lines.map((l) => `${l}\n`).join("");
      e.added.push(...s.lines);
      e.problem = undefined;
    } else {
      if (!e.problem && e.after === null) e.problem = NOT_THERE;
      const next = e.problem ? null : applyChunks(e.after, s.chunks);
      if (next === null) e.problem ??= "the lines it changes are not in the file";
      const lines = s.chunks.flatMap((c) => newOf(c.rows));
      const to = s.to ? entry(whole(s.to)) : e;
      if (to !== e) {
        Object.assign(to, { before: e.before, problem: e.problem });
        to.added.push(...e.added);
        e.after = null;
        e.problem = undefined;
      }
      if (!to.problem) to.after = next;
      to.added.push(...lines);
    }
  }
  return [...entries.values()].map(({ added, problem, ...e }) => ({
    ...e,
    kind:
      e.after === null && !problem ? "delete" : e.before === null && !problem ? "add" : "change",
    added: added.join("\n"),
    ...(problem ? { problem } : {}),
  }));
}
