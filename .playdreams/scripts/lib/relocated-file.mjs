// A FILE THAT MOVED BETWEEN var/ DIRS (paths.mjs RELOCATED_FILES) is MIGRATED before its first write
// at the new home, never shadowed. resolveRead prefers the new path, so a writer that simply created
// it would hide everything still at the legacy one (Civi's design log: 48 decisions vanished behind a
// fresh "## 1"). Readers that render against the file (a diff, a preview hash) read THROUGH to what
// the migration will produce, so what was shown before the move is byte-identical to what the write
// sees after it.
//
// BOTH PRESENT (a project the shadowing already hit): the two logs are RECONCILED by record identity —
// the heading text without its number, plus the body — legacy first and unchanged, then each record
// only the new log holds, renumbered after the legacy maximum with a note naming its old number (a
// number conflict is preserved, never overwritten). CRASH-SAFE: the result is published by temp file +
// rename, and only then is the legacy copy removed; a retry after a crash in between converges to
// the same file (an already-merged record keeps its number and is not noted twice).
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { legacyChain, RELOCATED_FILES } from "../paths.mjs";
import { execFileSync } from "./env-child.mjs";

const isRelocated = (rel) => Object.hasOwn(RELOCATED_FILES, String(rel).replaceAll("\\", "/"));
const NUMBERED = /^## (\d+)\.\s*/;
const NOTE_RE = /^<!-- migrated: .* -->$/gm;
// A record reference inside a log's meta line: `supersedes=<log>#<n>` (lib/memory-records.mjs ids).
const REF_RE = /(\bsupersedes=)([\w.-]+)#(\d+)\b/g;

/** The first legacy home of `rel` that exists (project-relative), or null. */
export function legacyHomeOf(root, rel, fsLike = nodeFs) {
  if (!isRelocated(rel)) return null;
  for (const prev of legacyChain(rel)) if (fsLike.existsSync(join(root, prev))) return prev;
  return null;
}

/** `{ preamble, records: [text] }` — records start at a line beginning with "## ". */
function split(text) {
  const parts = String(text)
    .replace(/\r\n/g, "\n")
    .split(/(?=^## )/m);
  const preamble = parts[0].startsWith("## ") ? "" : parts.shift();
  return { preamble, records: parts };
}
const identity = (rec) => {
  const [head, ...body] = rec.split("\n");
  const b = body.join("\n").replace(NOTE_RE, "").replace(/\s+/g, " ").trim();
  return `${head.replace(NUMBERED, "## ").trim()}\n${b}`;
};

/**
 * The legacy log with every record only `current` holds appended, renumbered and noted. Pure.
 * IDS AND REFERENCES MOVE TOGETHER: a `supersedes=<base>#<n>` written in the new log meant the NEW
 * log's #n. It is remapped to where that record lands — its new number when appended, the legacy
 * number when both logs held it identically — and a number the new log never had is kept and named
 * in a note (never guessed: it may have meant a legacy record, or nothing).
 */
export function reconcileLogs(legacy, current, { base = "design-log" } = {}) {
  const L = split(legacy);
  const legacyAt = new Map(L.records.map((r) => [identity(r), Number(NUMBERED.exec(r)?.[1]) || 0]));
  const seen = new Set(legacyAt.keys());
  let next = Math.max(0, ...legacyAt.values());
  // Pass 1: where each new-log number lands, and which records are appended.
  const map = new Map();
  const appended = [];
  for (const rec of split(current).records) {
    const id = identity(rec);
    const was = Number(NUMBERED.exec(rec)?.[1]) || 0;
    if (seen.has(id)) {
      if (was && legacyAt.get(id)) map.set(was, legacyAt.get(id));
      continue;
    }
    seen.add(id);
    let now = was;
    if (was) {
      next += 1;
      now = next;
      map.set(was, now);
    }
    appended.push({ rec: rec.replace(/\s+$/, ""), was, now });
  }
  // Pass 2: render, renumbering headings and remapping references together.
  let out = String(legacy).replace(/\r\n/g, "\n");
  if (!out.endsWith("\n")) out += "\n";
  for (const { rec, was, now } of appended) {
    const kept = [];
    const remapped = rec.replace(REF_RE, (all, k, b, n) => {
      if (b !== base) return all;
      if (map.has(Number(n))) return `${k}${b}#${map.get(Number(n))}`;
      kept.push(`${b}#${n}`);
      return all;
    });
    const [head, ...body] = remapped.split("\n");
    const rest = body.join("\n").replace(/^\n+/, "");
    const notes = [];
    if (was && was !== now) notes.push(`<!-- migrated: was ## ${was} in the new log -->`);
    for (const k of kept)
      notes.push(`<!-- migrated: reference kept: ${k} (not in the new log) -->`);
    const fresh = notes.filter((n) => !rest.includes(n));
    const h = was && was !== now ? head.replace(NUMBERED, () => `## ${now}. `) : head;
    out += fresh.length
      ? `\n${h}\n\n${fresh.join("\n")}\n\n${rest}\n`
      : `\n${h}\n${body.length ? `\n${rest}` : ""}\n`;
  }
  return out;
}

/** Publish `text` at `dest` atomically (temp file + rename): `dest` is never partially written. */
function publish(dest, text, fsLike) {
  fsLike.mkdirSync(dirname(dest), { recursive: true });
  const tmp = `${dest}.migrate-${process.pid}.tmp`;
  try {
    fsLike.writeFileSync(tmp, text);
    fsLike.renameSync(tmp, dest);
  } catch (e) {
    try {
      fsLike.rmSync(tmp, { force: true }); // never leave a stray temp beside a committed log
    } catch {
      /* best effort */
    }
    throw e;
  }
}

/**
 * Move (or, when both exist, reconcile) a relocated file's legacy copy into its new home, then
 * remove the legacy copy. Returns the legacy path it migrated from, or null (not relocated, or no
 * legacy copy left).
 */
export function migrateRelocated(root, rel, fsLike = nodeFs) {
  const prev = legacyHomeOf(root, rel, fsLike);
  if (!prev) return null;
  const dest = join(root, rel);
  const legacy = fsLike.readFileSync(join(root, prev), "utf8");
  const text = fsLike.existsSync(dest)
    ? reconcileLogs(legacy, fsLike.readFileSync(dest, "utf8"))
    : legacy;
  publish(dest, text, fsLike);
  fsLike.unlinkSync(join(root, prev));
  return prev;
}

/** The text a write at `rel` would start from — what migrateRelocated would publish — or null. */
export function readThrough(root, rel, fsLike = nodeFs) {
  const dest = join(root, rel);
  const prev = legacyHomeOf(root, rel, fsLike);
  const cur = fsLike.existsSync(dest) ? fsLike.readFileSync(dest, "utf8") : null;
  if (!prev) return cur;
  const legacy = fsLike.readFileSync(join(root, prev), "utf8");
  return cur === null ? legacy : reconcileLogs(legacy, cur);
}

/**
 * What a relocation changed, for the user: `{ note, staleRefs, lines }`. The new home is TRACKED
 * (var/state/ is gitignored, var/civi/ is not), and every tracked file still naming the old path is
 * listed — layout checks may block it. Not a git repo: the note alone, the scan skipped.
 */
export function relocationNotice(root, rel) {
  const neu = String(rel).replaceAll("\\", "/");
  const note = `note: ${neu} is TRACKED (not gitignored) — commit it`;
  let staleRefs = [];
  try {
    staleRefs = execFileSync("git", ["grep", "-l", "-F", "-e", RELOCATED_FILES[neu]], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split("\n")
      .map((s) => s.trim().replaceAll("\\", "/"))
      .filter((s) => s && s !== neu);
  } catch {
    /* no match (exit 1) or not a git repo: nothing to list */
  }
  const head = "update these references — layout checks may block the old path";
  const lines = staleRefs.length ? [note, head, ...staleRefs.map((s) => `  ${s}`)] : [note];
  return { note, staleRefs, lines };
}
