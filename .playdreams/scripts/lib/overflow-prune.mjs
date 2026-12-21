// THE OVERFLOW PRUNE (#11). An overflow record is deleted only when all three hold:
//  1. git evidence proves every byte is recoverable (overflow-git.mjs);
//  2. the file, atomically renamed to a unique `.pruning.<id>.<name>` quarantine, still hashes to
//     the proven SHA-256 — a bounded write REPLACES an overflow record at any moment
//     (memory-write.mjs), and a replacement that landed after the evidence is new, uncommitted
//     content — and, re-checked while it is still quarantined, the recovery path `<HEAD>:<path>`
//     still resolves to the proven blob (one `cat-file --batch-check`);
//  3. the whole audit landed: the SHA-256 in overflow/.preserved.json, one line in today's daily
//     log auto region (read back), then one JSON line per file in overflow/.pruned.jsonl — written
//     last, so a JSONL line means the delete ran with a complete audit behind it.
// Anything else puts the file back under its own name WITHOUT replacing a newer one (a hard link
// refuses an existing name; the fallback is a visible `.retained-<id>` name). A killed run leaves
// quarantine files; the next run restores them before anything else. MEMORY.md, session-notes and
// the manual regions of the daily logs are never touched. `error` is set whenever the prune could
// not do what was asked. Run by `memory-write.mjs --prune-overflow` and by /save-context — never
// by SessionStart.
import nodeFs from "node:fs";
import { join } from "node:path";
import { anchorUnits } from "../../hooks/transcript-anchors.mjs";
import { appendAutoLines } from "../memory-daily.mjs";
import { atomicWrite } from "../memory-write.mjs";
import { datedMemory, MEMORY_OVERFLOW_DIR } from "../paths.mjs";
import { defaultRunGit, overflowEvidence } from "./overflow-git.mjs";
import {
  overflowNames,
  PRESERVED_FILE,
  PRUNED_LOG,
  readPreserved,
  sha256,
} from "./overflow-preserved.mjs";

export const QUARANTINE = /^\.pruning\.[a-z0-9]+\.(.+\.overflow\.md)$/;

const defaultAppendDaily = (root, date, lines) =>
  appendAutoLines(root, date, lines, { splitEntries: anchorUnits });
const rand = () => Math.random().toString(36).slice(2, 10);

/** Put `from` back as `dir/name`, never over a newer file. Returns the name it now has. */
function restore(dir, from, name, fsLike) {
  let linked = false;
  try {
    fsLike.linkSync(from, join(dir, name)); // fails on an existing name: never clobbers
    linked = true;
  } catch {
    linked = false;
  }
  if (linked) {
    try {
      fsLike.rmSync(from, { force: true });
    } catch {
      /* a second name for the same bytes; the next run restores it */
    }
    return name;
  }
  const kept = name.replace(/\.overflow\.md$/, () => `.retained-${rand()}.overflow.md`);
  try {
    fsLike.renameSync(from, join(dir, kept));
    return kept;
  } catch {
    return null; // still under its quarantine name; the next run restores it
  }
}

function recoverQuarantine(dir, fsLike) {
  const notes = [];
  for (const n of overflowNames(dir, fsLike)) {
    const m = QUARANTINE.exec(n);
    if (!m) continue;
    const as = restore(dir, join(dir, n), m[1], fsLike);
    notes.push(
      `[memory] restored ${m[1]} from an interrupted prune${as && as !== m[1] ? ` as ${as}` : ""}`,
    );
  }
  return notes;
}

function writeAudit(root, dir, recs, { fsLike, now, appendDaily }) {
  const stamp = now().toISOString();
  const date = stamp.slice(0, 10);
  const step = (label, fn) => {
    try {
      fn();
      return null;
    } catch (err) {
      return `${label}: ${err.message}`;
    }
  };
  return (
    step(PRESERVED_FILE, () => {
      const reg = readPreserved(dir, fsLike);
      for (const p of recs) reg[p.name] = { sha256: p.sha256, commit: p.sha12, path: p.fullPath };
      atomicWrite(join(dir, PRESERVED_FILE), `${JSON.stringify(reg, null, 2)}\n`, { fsLike });
    }) ??
    step("daily log", () => {
      appendDaily(
        root,
        date,
        recs.map((p) => p.line),
      );
      const text = fsLike.readFileSync(join(root, datedMemory(date)), "utf8");
      const lost = recs.filter((p) => !text.includes(p.line)).length;
      if (lost) throw new Error(`${lost} audit line(s) did not land`);
    }) ??
    step(PRUNED_LOG, () => {
      let cur = "";
      try {
        cur = fsLike.readFileSync(join(dir, PRUNED_LOG), "utf8");
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
      const add = recs
        .map(
          (p) =>
            `${JSON.stringify({ ts: stamp, file: p.name, commit: p.sha12, path: p.fullPath, sha256: p.sha256 })}\n`,
        )
        .join("");
      atomicWrite(join(dir, PRUNED_LOG), cur + add, { fsLike });
    })
  );
}

/**
 * The names whose recovery command would fail RIGHT NOW: `<head>:<path>` must still resolve to the
 * proven blob. Run while every file is still quarantined (one spawn), so a failure restores it —
 * never after the only filesystem copy is gone. Any git failure counts every file as unreadable.
 */
function unreadableNow(git, top, head, held) {
  try {
    const input = held.map((h) => `${head}:${h.rec.fullPath}\n`).join("");
    const out = Buffer.from(git(["cat-file", "--batch-check"], { cwd: top, input }))
      .toString("utf8")
      .split("\n");
    return new Set(
      held
        .filter((h, i) => {
          const [oid, type] = String(out[i] ?? "").split(" ");
          return oid !== h.rec.blob || type !== "blob";
        })
        .map((h) => h.rec.name),
    );
  } catch {
    return new Set(held.map((h) => h.rec.name));
  }
}

const addError = (result, msg) => {
  result.error = [result.error, msg].filter(Boolean).join("; ");
};

export function pruneOverflow(
  root = ".",
  { runGit, fsLike = nodeFs, now = () => new Date(), appendDaily = defaultAppendDaily } = {},
) {
  const dir = join(root, MEMORY_OVERFLOW_DIR);
  const notes = recoverQuarantine(dir, fsLike);
  const names = overflowNames(dir, fsLike);
  const result = {
    checked: names.length,
    pruned: [],
    kept: [],
    unreadable: [],
    notes,
    error: null,
  };
  if (!names.length) return result;
  const git = runGit ?? defaultRunGit(root);
  const ev = overflowEvidence(root, names, { runGit: git, fsLike });
  result.error = ev.error;
  let held = [];
  for (const n of names) {
    const f = ev.files[n];
    if (!f?.preserved) {
      result.kept.push({ name: n, reason: f?.reason ?? "no evidence" });
      continue;
    }
    const q = join(dir, `.pruning.${rand()}.${n}`);
    try {
      fsLike.renameSync(join(dir, n), q);
    } catch (err) {
      result.kept.push({ name: n, reason: `could not quarantine (${err.code ?? err.message})` });
      continue;
    }
    let same = false;
    try {
      same = sha256(fsLike.readFileSync(q)) === f.sha256;
    } catch {
      same = false;
    }
    if (!same) {
      restore(dir, q, n, fsLike);
      result.kept.push({ name: n, reason: "replaced after the evidence was taken" });
      continue;
    }
    const sha12 = ev.head.slice(0, 12);
    const recover =
      f.reason === "raw"
        ? `git show ${sha12}:${f.fullPath}`
        : `git show ${sha12}:${f.fullPath} (stored with LF endings; the pruned copy had CRLF)`;
    const line = `[memory] pruned ${n} — preserved at ${sha12}, recover: ${recover}`;
    held.push({
      q,
      rec: { name: n, sha12, fullPath: f.fullPath, blob: f.blob, sha256: f.sha256, line },
    });
  }
  if (!held.length) return result;
  const lost = unreadableNow(git, ev.top, ev.head, held);
  for (const h of held.filter((x) => lost.has(x.rec.name))) {
    restore(dir, h.q, h.rec.name, fsLike);
    result.kept.push({ name: h.rec.name, reason: "HEAD blob not readable from git — kept" });
    result.unreadable.push(h.rec.name);
  }
  if (lost.size) addError(result, `${lost.size} proven file(s) not readable from git — kept`);
  held = held.filter((x) => !lost.has(x.rec.name));
  if (!held.length) return result;

  const failed = writeAudit(
    root,
    dir,
    held.map((h) => h.rec),
    { fsLike, now, appendDaily },
  );
  if (failed) {
    for (const h of held) {
      restore(dir, h.q, h.rec.name, fsLike);
      result.kept.push({ name: h.rec.name, reason: "audit not written" });
    }
    addError(result, `audit write failed (${failed}) — nothing deleted`);
    return result;
  }
  let stuck = 0;
  for (const h of held) {
    try {
      fsLike.rmSync(h.q);
      result.pruned.push(h.rec);
    } catch (err) {
      restore(dir, h.q, h.rec.name, fsLike);
      result.kept.push({ name: h.rec.name, reason: `delete failed (${err.code ?? err.message})` });
      stuck += 1;
    }
  }
  if (stuck) addError(result, `${stuck} proven file(s) could not be deleted and were put back`);
  return result;
}

export function formatPruneReport(r) {
  const out = [...r.notes];
  if (!r.checked) return [...out, "No overflow files."];
  out.push(...r.pruned.map((p) => p.line));
  for (const k of r.kept) out.push(`[memory] kept ${k.name} — ${k.reason}`);
  if (r.error) out.push(`[memory] overflow prune FAILED: ${r.error}`);
  return out;
}
