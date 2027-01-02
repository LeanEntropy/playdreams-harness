// The Keys page editor, pure: applyEdits(text, changes) rewrites only the lines a change
// names and keeps every other byte (EOL style, BOM, trailing newline, comments, order). It follows
// the resolver (env-layers.mjs parseEnvText): the FIRST active `KEY=` line is the one that counts,
// so that is the line edited; later duplicates are reported by name. Values pass through here and
// nowhere else in the module's output except the returned text; errors name keys only.

export const ADDED_HEADER = "# --- Added in Studio Settings ---";
// A disabled line: the active line, byte for byte, behind this prefix. The resolver skips it (it is a
// comment), and its own spelling keeps it apart from a template's `# KEY=example` placeholder, so
// an env file copied from the template never reads as a page of disabled keys.
export const DISABLED_PREFIX = "# disabled: ";
const SAFE = /^[A-Za-z0-9_./:@+=,~-]*$/;

/**
 * The file spelling of one value. Unquoted when it is plain, else wrapped in double quotes:
 * parseEnvText strips one outer quote at each end and never unescapes, so any single-line value
 * reads back exactly.
 */
export function quoteValue(value) {
  const v = String(value);
  return SAFE.test(v) ? v : `"${v}"`;
}

// One physical line: its text (without the terminator) and its own terminator ("\r\n", "\n", "").
function splitLines(body) {
  const out = [];
  let at = 0;
  while (at < body.length) {
    const nl = body.indexOf("\n", at);
    if (nl === -1) {
      out.push({ text: body.slice(at), eol: "" });
      break;
    }
    const cr = nl > at && body[nl - 1] === "\r";
    out.push({ text: body.slice(at, cr ? nl - 1 : nl), eol: cr ? "\r\n" : "\n" });
    at = nl + 1;
  }
  return out;
}

const activeKey = (text) => {
  const t = text.trim();
  if (!t || t.startsWith("#") || !t.includes("=")) return null;
  return t.slice(0, t.indexOf("=")).trim();
};
/** The key a disabled line holds, or null. */
export const disabledKey = (text) => {
  const indent = /^\s*/.exec(text)[0];
  const rest = text.slice(indent.length);
  return rest.startsWith(DISABLED_PREFIX) ? activeKey(rest.slice(DISABLED_PREFIX.length)) : null;
};
/** Every disabled key's value (the first disabled line counts, like the resolver's first line). */
export function disabledVars(text) {
  const out = {};
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.replace(/\r$/, "");
    const k = disabledKey(line);
    if (!k || out[k] !== undefined) continue;
    const t = line.trim().slice(DISABLED_PREFIX.length).trim();
    out[k] = t
      .slice(t.indexOf("=") + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
  }
  return out;
}
const placeholderKey = (text) => /^\s*#\s*([A-Z_][A-Z0-9_]*)\s*=/.exec(text)?.[1] ?? null;

/**
 * applyEdits(text, changes, { isCustom }) -> { text, applied: [key], duplicates: [key],
 * deleted: { [key]: lines }, conflicts: [key] }. changes: [{ key, op: "set" | "clear" | "delete"
 * | "rename" | "disable" | "enable", value?, to? }]. A disable puts DISABLED_PREFIX in front of EVERY
 * active line of the name (indent kept), an enable takes it off every disabled line, so the pair
 * round-trips byte for byte. An enable while an active line exists would make two values compete:
 * the key goes to `conflicts` and nothing changes for it (the caller refuses the write).
 * A delete also removes the name's disabled lines. A rename (key -> to) rewrites the first active line's name in place.
 * A delete removes EVERY active line of the name (no duplicate can become active); a registered
 * key keeps one `# KEY=` slot where its first line was, a custom key loses its lines.
 * A set edits the first active line in place,
 * else uncomments the first `# KEY=` placeholder, else appends (a custom key under ADDED_HEADER).
 * A clear writes `KEY=` on the active line (the comment above it stays); with no active line there
 * is nothing to clear and the key is not in `applied`.
 */
export function applyEdits(text, changes, { isCustom = () => false } = {}) {
  const src = String(text ?? "");
  const bom = src.startsWith("﻿") ? "﻿" : "";
  const body = bom ? src.slice(1) : src;
  const lines = splitLines(body);
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const applied = [];
  const duplicates = [];
  const deleted = {};
  const conflicts = [];
  const drop = (l) => lines.splice(lines.indexOf(l), 1);
  for (const c of changes) {
    if (c.op === "rename") {
      // In place: the first active line takes the new name, its value and position kept; later
      // duplicates of the old name go, so none can become active under it.
      const hits = lines.filter((l) => activeKey(l.text) === c.key);
      if (!hits.length) continue;
      const at = hits[0].text.indexOf(c.key);
      hits[0].text = `${hits[0].text.slice(0, at)}${c.to}${hits[0].text.slice(at + c.key.length)}`;
      hits.slice(1).forEach(drop);
      applied.push(c.key);
      continue;
    }
    if (c.op === "disable" || c.op === "enable") {
      const active = lines.filter((l) => activeKey(l.text) === c.key);
      const off = lines.filter((l) => disabledKey(l.text) === c.key);
      if (c.op === "enable" && active.length && off.length) {
        conflicts.push(c.key);
        continue;
      }
      const hits = c.op === "disable" ? active : off;
      if (!hits.length) continue;
      for (const l of hits) {
        const indent = /^\s*/.exec(l.text)[0];
        const rest = l.text.slice(indent.length);
        l.text =
          indent +
          (c.op === "disable" ? DISABLED_PREFIX + rest : rest.slice(DISABLED_PREFIX.length));
      }
      applied.push(c.key);
      continue;
    }
    if (c.op === "delete") {
      const hits = lines.filter(
        (l) => activeKey(l.text) === c.key || disabledKey(l.text) === c.key,
      );
      if (!hits.length) continue;
      if (isCustom(c.key)) hits.forEach(drop);
      else {
        hits[0].text = `${/^\s*/.exec(hits[0].text)[0]}# ${c.key}=`;
        hits.slice(1).forEach(drop);
      }
      deleted[c.key] = hits.length;
      applied.push(c.key);
      continue;
    }
    const value = c.op === "clear" ? "" : String(c.value ?? "");
    const line = `${c.key}=${quoteValue(value)}`;
    const active = lines.filter((l) => activeKey(l.text) === c.key);
    if (active.length > 1 && !duplicates.includes(c.key)) duplicates.push(c.key);
    if (active.length) {
      const l = active[0];
      const indent = /^\s*/.exec(l.text)[0];
      l.text = `${indent}${line}`;
      applied.push(c.key);
      continue;
    }
    if (c.op === "clear") continue;
    const ph = lines.find((l) => placeholderKey(l.text) === c.key);
    if (ph) {
      ph.text = `${/^\s*/.exec(ph.text)[0]}${line}`;
      applied.push(c.key);
      continue;
    }
    const last = lines.at(-1);
    if (last && last.eol === "") last.eol = eol;
    if (isCustom(c.key) && !lines.some((l) => l.text.trim() === ADDED_HEADER)) {
      if (lines.length && lines.at(-1).text.trim() !== "") lines.push({ text: "", eol });
      lines.push({ text: ADDED_HEADER, eol });
    }
    lines.push({ text: line, eol });
    applied.push(c.key);
  }
  // A file that had no trailing newline keeps none; an empty or newline-ended one ends with one.
  if (body && !body.endsWith("\n") && lines.length) lines.at(-1).eol = "";
  const out = bom + lines.map((l) => l.text + l.eol).join("");
  return { text: out, applied, duplicates, deleted, conflicts };
}
