import assert from "node:assert/strict";
import nodeFs, { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AUTO_MARK } from "../memory-daily.mjs";
import { datedMemory, GAME_MEMORY, MEMORY_OVERFLOW_DIR, SESSION_NOTES } from "../paths.mjs";
import { PRESERVED_FILE, PRUNED_LOG } from "./overflow-preserved.mjs";
import { formatPruneReport, pruneOverflow } from "./overflow-prune.mjs";
import { overflowRepo } from "./overflow-repo-fixture.mjs";

const N = "2026-09-10.md.overflow.md";
const NOW = () => new Date("2026-09-24T10:00:00Z");

function seeded() {
  const r = overflowRepo();
  r.put(N, "- dropped fact\n");
  r.put("session-notes.md.overflow.md", "- notes drop\n");
  r.commitAll();
  r.put("new.md.overflow.md", "- not committed\n");
  writeFileSync(join(r.root, GAME_MEMORY), "# Facts\n");
  writeFileSync(join(r.root, SESSION_NOTES), "## Status\n");
  writeFileSync(
    join(r.root, datedMemory("2026-09-24")),
    `## Manual\n\nkeep me\n\n${AUTO_MARK}\n\n- auto 1\n`,
  );
  return r;
}

test("prunes committed files, keeps the rest, audits first, touches nothing else", () => {
  const r = seeded();
  const before = [GAME_MEMORY, SESSION_NOTES].map((p) => readFileSync(join(r.root, p), "utf8"));
  const res = pruneOverflow(r.root, { now: NOW });
  assert.equal(res.error, null);
  assert.deepEqual(res.pruned.map((p) => p.name).sort(), [N, "session-notes.md.overflow.md"]);
  assert.deepEqual(res.kept, [{ name: "new.md.overflow.md", reason: "untracked or ignored" }]);
  assert.ok(!existsSync(join(r.root, MEMORY_OVERFLOW_DIR, N)));
  assert.ok(existsSync(join(r.root, MEMORY_OVERFLOW_DIR, "new.md.overflow.md")));
  const log = readFileSync(join(r.root, MEMORY_OVERFLOW_DIR, PRUNED_LOG), "utf8")
    .trim()
    .split("\n");
  assert.equal(log.length, 2);
  assert.equal(JSON.parse(log[0]).path, r.path(JSON.parse(log[0]).file));
  const daily = readFileSync(join(r.root, datedMemory("2026-09-24")), "utf8");
  assert.match(daily, /^## Manual\n\nkeep me\n/, "manual region byte-identical");
  assert.match(daily, /- auto 1/);
  assert.match(
    daily,
    /\[memory\] pruned 2026-09-10\.md\.overflow\.md — preserved at [0-9a-f]{12}, recover: git show [0-9a-f]{12}:\.playdreams\/var\/memory\/overflow\/2026-09-10\.md\.overflow\.md/,
  );
  const after = [GAME_MEMORY, SESSION_NOTES].map((p) => readFileSync(join(r.root, p), "utf8"));
  assert.deepEqual(after, before, "MEMORY.md and session-notes untouched");
  const reg = JSON.parse(readFileSync(join(r.root, MEMORY_OVERFLOW_DIR, PRESERVED_FILE), "utf8"));
  assert.ok(reg[N].sha256 && reg[N].commit);
  assert.deepEqual(res.unreadable, []);
  const recovered = r.git("show", `${res.pruned[0].sha12}:${res.pruned[0].fullPath}`);
  assert.ok(recovered.length > 0);
});

test("a CRLF working copy records a recovery that names its line endings", () => {
  const r = overflowRepo({ autocrlf: "true" });
  r.put(N, "- one\n- two\n");
  r.commitAll();
  r.put(N, "- one\r\n- two\r\n");
  const res = pruneOverflow(r.root, { now: NOW });
  assert.equal(res.error, null);
  const p = res.pruned[0];
  assert.match(
    p.line,
    /recover: git show [0-9a-f]{12}:\S+ \(stored with LF endings; the pruned copy had CRLF\)$/,
  );
  assert.equal(
    r.git("show", `${p.sha12}:${p.fullPath}`).replace(/\n/g, "\r\n"),
    "- one\r\n- two\r\n",
  );
});

test("a delete that fails puts the file back and fails the run; a re-run prunes it", () => {
  const r = seeded();
  let failed = false;
  const failing = {
    ...nodeFs,
    rmSync: (p, ...a) => {
      if (!failed && String(p).includes(".pruning.")) {
        failed = true; // the first delete (N sorts first) fails once
        throw new Error("simulated EBUSY");
      }
      return nodeFs.rmSync(p, ...a);
    },
  };
  const res = pruneOverflow(r.root, { now: NOW, fsLike: failing });
  assert.match(res.error, /could not be deleted/);
  assert.ok(existsSync(join(r.root, MEMORY_OVERFLOW_DIR, N)), "back under its own name");
  const again = pruneOverflow(r.root, { now: NOW });
  assert.deepEqual(
    again.pruned.map((p) => p.name),
    [N],
  );
  assert.ok(!existsSync(join(r.root, MEMORY_OVERFLOW_DIR, N)));
});

test("nothing to prune reports so; a git failure keeps every file and fails the run", () => {
  const r = overflowRepo();
  assert.deepEqual(formatPruneReport(pruneOverflow(r.root, { now: NOW })), ["No overflow files."]);
  r.put("x.md.overflow.md", "x\n");
  const res = pruneOverflow(r.root, { now: NOW });
  assert.match(res.error, /git unavailable or no commit/);
  assert.deepEqual(formatPruneReport(res), [
    "[memory] kept x.md.overflow.md — git unavailable or no commit",
    "[memory] overflow prune FAILED: git unavailable or no commit",
  ]);
});
