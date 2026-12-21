import { hookFileOf, normalizeCommand, STOCK_FIELDS } from "./settings-hooks-merge.mjs";

// The STRUCTURAL half of the sidecar resolver. A line merge conflicts whenever both sides touched
// lines inside one hunk's context — for JSON that is most of the time, because a one-key upstream
// change sits next to the project's own customized keys (engine-maps: engineVersion beside fonts).
// So a JSON file whose line merge conflicts is merged again BY KEY PATH over base/ours/theirs: a key
// changed on one side only, or identically on both, is not a conflict. Arrays are atomic, except the
// .claude/settings.json permission lists (sets) and its hooks (stock entries matched structurally —
// the updater has already merged the hook wiring, so all that is asked is "is every stock entry in
// yours"). Anything still conflicting is NAMED by key path, so the residue says why it is left.

export const SETTINGS_REL = ".claude/settings.json";
const NO_BASE = Symbol("no-base");
const FAIL = Symbol("unparseable");

const V = (verdict, confidence, evidence, extra) => ({ verdict, confidence, evidence, ...extra });
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const norm = (rel) => String(rel).replaceAll("\\", "/");
const isSettings = (rel) => norm(rel) === SETTINGS_REL;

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

// --- settings.json: hooks and permission lists ---

const matcherOf = (g) => (g?.matcher == null ? "" : String(g.matcher));
const sameStockFields = (a, b) =>
  STOCK_FIELDS.every((f) =>
    f === "command"
      ? normalizeCommand(a.command) === normalizeCommand(b.command)
      : f === "type"
        ? (a.type ?? "command") === (b.type ?? "command")
        : (a[f] ?? null) === (b[f] ?? null),
  );

// Every stock hook entry, under its event + matcher, must exist in yours. Your extra entries and
// groups are yours. Returns the missing ones as key paths.
function missingHooks(ours, theirs) {
  const missing = [];
  for (const [event, groups] of Object.entries(isObj(theirs) ? theirs : {})) {
    const mine = Array.isArray(ours?.[event]) ? ours[event] : [];
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const e of Array.isArray(g?.hooks) ? g.hooks : []) {
        const found = mine.some(
          (og) =>
            matcherOf(og) === matcherOf(g) &&
            (og.hooks ?? []).some((oe) => isObj(oe) && isObj(e) && sameStockFields(oe, e)),
        );
        if (!found)
          missing.push(
            `hooks.${event}[matcher=${JSON.stringify(matcherOf(g))}] ${hookFileOf(e?.command) ?? e?.command ?? "?"}`,
          );
      }
    }
  }
  return missing;
}

// A list as a SET: subsumed -> yours; with a base -> yours, minus what upstream dropped, plus what
// upstream added; without a base nothing can be added safely, so it conflicts.
function mergeSet(b, o, t) {
  const key = (v) => JSON.stringify(v);
  const has = (arr, v) => arr.some((x) => key(x) === key(v));
  if (t.every((v) => has(o, v))) return { value: o };
  if (!Array.isArray(b)) return { conflict: true };
  const dropped = b.filter((v) => !has(t, v));
  const added = t.filter((v) => !has(b, v) && !has(o, v));
  return { value: [...o.filter((v) => !has(dropped, v)), ...added] };
}

// --- the key-path merge ---

function mergeNode(b, o, t, path, out, settings) {
  if (deepEqual(o, t)) return o;
  const hasBase = b !== NO_BASE;
  if (hasBase && deepEqual(b, t)) return o;
  if (hasBase && deepEqual(b, o)) return t;
  if (!hasBase && t === undefined) return o; // subsumption: theirs carries nothing here
  if (settings && path.length === 1 && path[0] === "hooks" && isObj(o) && isObj(t)) {
    out.push(...missingHooks(o, t));
    return o;
  }
  if (settings && path[0] === "permissions" && Array.isArray(o) && Array.isArray(t)) {
    const r = mergeSet(hasBase ? b : null, o, t);
    if (r.conflict) out.push(pathStr(path));
    return r.conflict ? o : r.value;
  }
  if (isObj(o) && isObj(t)) {
    const res = {};
    for (const k of [...Object.keys(o), ...Object.keys(t).filter((k) => !Object.hasOwn(o, k))]) {
      const bk = hasBase ? (isObj(b) ? b[k] : undefined) : NO_BASE;
      const v = mergeNode(bk, o[k], t[k], [...path, k], out, settings);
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

// null when the file is not JSON (or any side fails to parse) — the caller keeps the line verdict.
// Without a base only SUBSUMPTION is decidable (theirs entirely contained in ours), and only for
// settings.json, whose hook wiring the updater merged before the sidecar was written.
export function mergeJsonThreeWay({ rel, ours, base, theirs }) {
  if (!/\.json$/i.test(norm(rel))) return null;
  if (base == null && !isSettings(rel)) return null;
  const o = parse(ours);
  const t = parse(theirs);
  const b = base == null ? NO_BASE : parse(base);
  if (o === FAIL || t === FAIL || b === FAIL) return null;
  const conflicts = [];
  const merged = mergeNode(b, o, t, [], conflicts, isSettings(rel));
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

// The verdict for a row the exact rules could not settle. `base` may be null only for
// settings.json (structural subsumption); every other caller has a base by then.
export function decideMerge({ rel, ours, base, theirs, mergeFn }) {
  if (base == null) {
    const s = mergeJsonThreeWay({ rel, ours, base, theirs });
    if (s?.clean)
      return V(
        "MERGED",
        "exact",
        "no merge base, but every upstream hook, matcher, permission and key is already in your file",
        { merged: s.content },
      );
    return null;
  }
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
