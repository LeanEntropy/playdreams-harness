// UPDATER: quarantine store files the incoming release does not list. install-into.mjs always
// overwrites the store files a release lists (the store is outside MANAGED_HASH_SCOPES), but it never
// deletes — so a `.jsonl` a project or agent dropped into `.playdreams/knowledge/`, or one a release
// removed upstream, would otherwise sit on the lookup chain forever. After the copy, every such file
// MOVES to `.playdreams/var/knowledge/quarantine/<YYYY-MM-DD>/<path under knowledge/>` and is
// reported. Moved, never deleted: the project can inspect it (a nomination belongs in the outbox).
// Selection would already skip it (lib/field-knowledge-store.mjs); quarantine keeps the store equal to
// the release. `--force` changes nothing here: unlisted is unlisted.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { KNOWLEDGE_DIR } from "./field-knowledge-record.mjs";

export const QUARANTINE_DIR = ".playdreams/var/knowledge/quarantine";

const toPosix = (p) => p.replaceAll("\\", "/");

/** Every `.jsonl` under the target's store (posix repo-relative, sorted). */
function storeJsonl(fsLike, targetRoot) {
  const out = [];
  const walk = (rel) => {
    let entries = [];
    try {
      entries = fsLike.readdirSync(nodePath.join(targetRoot, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(child);
      else if (e.name.endsWith(".jsonl")) out.push(child);
    }
  };
  walk(KNOWLEDGE_DIR);
  return out.sort();
}

function moveFile(fsLike, from, to) {
  fsLike.mkdirSync(nodePath.dirname(to), { recursive: true });
  try {
    fsLike.renameSync(from, to);
  } catch {
    // Cross-device or locked rename: copy then remove, so the move still happens.
    fsLike.writeFileSync(to, fsLike.readFileSync(from));
    fsLike.rmSync(from, { force: true });
  }
}

/**
 * Move every store `.jsonl` under `targetRoot` that `manifest.managed` does not list into the dated
 * quarantine dir. Returns `[{ from, to }]` (posix repo-relative). `dryRun` reports without moving.
 * Never throws: a file that cannot be moved is reported with `error`.
 */
export function quarantineUnlistedKnowledge({
  fsLike = nodeFs,
  targetRoot,
  manifest,
  dryRun = false,
  today = new Date().toISOString().slice(0, 10),
  log = console.log,
} = {}) {
  const files = new Set((manifest?.managed?.files ?? []).map(toPosix));
  const dirs = (manifest?.managed?.directories ?? []).map(
    (d) => `${toPosix(d).replace(/\/+$/, "")}/`,
  );
  const listed = (rel) => files.has(rel) || dirs.some((d) => rel.startsWith(d));
  const moved = [];
  for (const rel of storeJsonl(fsLike, targetRoot)) {
    if (listed(rel)) continue;
    const under = rel.slice(KNOWLEDGE_DIR.length + 1);
    let to = `${QUARANTINE_DIR}/${today}/${under}`;
    for (let n = 1; fsLike.existsSync(nodePath.join(targetRoot, to)); n++)
      to = `${QUARANTINE_DIR}/${today}/${under}.${n}`;
    const entry = { from: rel, to };
    if (!dryRun) {
      try {
        moveFile(fsLike, nodePath.join(targetRoot, rel), nodePath.join(targetRoot, to));
      } catch (e) {
        entry.error = String(e?.message ?? e);
      }
    }
    moved.push(entry);
  }
  for (const m of moved)
    log(
      m.error
        ? `[install] knowledge: could not quarantine unlisted ${m.from}: ${m.error}`
        : `[install] knowledge: ${m.from} is not in this release — ${dryRun ? "would move" : "moved"} to ${m.to}`,
    );
  return moved;
}
