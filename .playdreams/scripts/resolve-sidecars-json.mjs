// The STRUCTURAL half of the sidecar resolver. A line merge conflicts whenever both sides touched
// lines inside one hunk's context — for JSON that is most of the time, because a one-key upstream
// change sits next to the project's own customized keys (engine-maps: engineVersion beside fonts).
// So a JSON file whose line merge conflicts is merged again BY KEY PATH over base/ours/theirs: a key
// changed on one side only, or identically on both, is not a conflict. Arrays are atomic. Anything still conflicting is NAMED by key path, so the residue says why it is left.

const FAIL = Symbol("unparseable");

const V = (verdict, confidence, evidence, extra) => ({ verdict, confidence, evidence, ...extra });
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const norm = (rel) => String(rel).replaceAll("\\", "/");

function parse(text) {
  try {
    return JSON.parse(String(text).replace(/^﻿/, ""));
  } catch {
    return FAIL;
  }
}

export function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
}

const pathStr = (path) =>
  path
    .map((k, i) =>
      /^[A-Za-z_$][\w$]*$/.test(k) ? `${i ? "." : ""}${k}` : `[${JSON.stringify(k)}]`,
    )
    .join("") || "(root)";

// --- the key-path merge ---

function mergeNode(b, o, t, path, out) {
  if (deepEqual(o, t) || deepEqual(b, t)) return o;
  if (deepEqual(b, o)) return t;
  if (isObj(o) && isObj(t)) {
    const res = {};
    for (const k of [...Object.keys(o), ...Object.keys(t).filter((k) => !Object.hasOwn(o, k))]) {
      const v = mergeNode(isObj(b) ? b[k] : undefined, o[k], t[k], [...path, k], out);
      if (v !== undefined) res[k] = v;
    }
    return res;
  }
  out.push(pathStr(path));
  return o;
}

// Re-serialize in YOUR file's style: its indent, its line endings, its BOM and final newline.
function serializeLike(text, value) {
  const s = String(text);
  const indent = /\n([ \t]+)\S/.exec(s)?.[1] ?? "  ";
  const eol = /\r\n/.test(s) ? "\r\n" : "\n";
  const body = JSON.stringify(value, null, indent).replace(/\n/g, eol);
  return `${s.startsWith("﻿") ? "﻿" : ""}${body}${/\n$/.test(s) ? eol : ""}`;
}

// null when the file is not JSON, a side fails to parse or there is no base — the caller keeps the
// line verdict.
export function mergeJsonThreeWay({ rel, ours, base, theirs }) {
  if (!/\.json$/i.test(norm(rel)) || base == null) return null;
  const o = parse(ours);
  const t = parse(theirs);
  const b = parse(base);
  if (o === FAIL || t === FAIL || b === FAIL) return null;
  const conflicts = [];
  const merged = mergeNode(b, o, t, [], conflicts);
  if (conflicts.length) return { clean: false, conflicts };
  if (deepEqual(merged, o)) return { clean: true, unchanged: true, content: String(ours) };
  return { clean: true, unchanged: false, content: serializeLike(ours, merged) };
}

// 1-based line numbers of each conflict marker in a merge-file result, so a text conflict says
// WHERE it is.
export function conflictLines(content) {
  if (typeof content !== "string") return [];
  return content
    .split(/\r?\n/)
    .flatMap((l, i) => (l.startsWith("<<<<<<< ") || l === "<<<<<<<" ? [i + 1] : []));
}

const list = (a, n = 6) =>
  `${a.slice(0, n).join("; ")}${a.length > n ? ` (+${a.length - n} more)` : ""}`;

// The verdict for a row the exact rules could not settle; null without a base.
export function decideMerge({ rel, ours, base, theirs, mergeFn }) {
  if (base == null) return null;
  const m = mergeFn({ ours, base, theirs });
  if (m.clean) return V("MERGED", "exact", "3-way merge applied cleanly", { merged: m.content });
  const s = mergeJsonThreeWay({ rel, ours, base, theirs });
  if (s?.clean)
    return V(
      "MERGED",
      "exact",
      s.unchanged
        ? "JSON 3-way merge by key path: upstream's changes are already in your file"
        : "JSON 3-way merge by key path applied cleanly (no key changed differently on both sides)",
      { merged: s.content },
    );
  if (s)
    return V(
      "MERGE",
      "none",
      `conflicting key path(s) — changed differently on both sides: ${list(s.conflicts)}`,
      { conflictPaths: s.conflicts },
    );
  if (m.conflicts > 0) {
    const at = conflictLines(m.content);
    return V(
      "MERGE",
      "none",
      `${m.conflicts} conflicting hunk(s) — both sides changed the same lines${at.length ? ` (at line ${at.join(", ")} of the merged text)` : ""}`,
    );
  }
  return V("MERGE", "none", `git merge-file failed (${m.error ?? "unknown"})`);
}
