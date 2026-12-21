// 6.2 — research notes reach a dispatch as an index only: one line per valid note, newest first,
// at most 8 lines and 600 chars, `stale` shown, malformed notes skipped and counted, no body line,
// inside the replay ceiling; no research dir leaves the block byte-identical. 6.3 (inventory) — the
// echo check reads every note's slug, question, summary, source URLs and titles.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gatherSources, projectAgentMemory, REPLAY_CEILING } from "../memory-replay.mjs";
import { ART_LOG, GAME_MEMORY } from "../paths.mjs";
import { NOTE, writeNote } from "./research.fixtures.test.mjs";
import {
  INDEX_CHARS,
  INDEX_HEADER,
  researchEcho,
  researchIndex,
  researchInventory,
} from "./research-index.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const NOW = "2026-10-26T12:00:00.000Z";
const BODY = "BODY-SENTINEL-7f3a never injected";

function notes(n, role = "jen") {
  const root = makeTempDir("pd-research-");
  for (let i = 0; i < n; i++) {
    const day = String(1 + i).padStart(2, "0");
    writeNote(
      root,
      role,
      `note-${day}`,
      NOTE({ summary: `Short summary ${day}.`, accessed: `2026-09-${day}`, body: BODY }),
    );
  }
  return root;
}

test("12 notes -> 8 lines, <= 600 chars, newest first, no body line", () => {
  const root = notes(12);
  const r = researchIndex(root, "jen", { now: NOW });
  assert.equal(r.lines.length, 8);
  assert.ok(r.text.length <= INDEX_CHARS);
  assert.ok(r.text.startsWith(INDEX_HEADER));
  assert.match(r.lines[0], /^note-12 — Short summary 12\. \[market, accessed 2026-09-12\]$/);
  assert.match(r.lines[7], /^note-05 /);
  assert.equal(r.text.includes("BODY-SENTINEL"), false);
});

test("a stale note is listed as stale; a malformed one is skipped and counted", () => {
  const root = notes(1);
  writeNote(root, "jen", "old-market", NOTE({ accessed: "2026-01-02", summary: "Old data." }));
  writeNote(root, "jen", "broken", "summary: no question, no class\n");
  const r = researchIndex(root, "jen", { now: NOW });
  assert.equal(r.skipped, 1);
  assert.ok(r.lines.some((l) => /^old-market .* stale$/.test(l)));
  assert.equal(researchIndex(root, "dani", { now: NOW }).text, "");
});

test("the replay block holds the index inside the ceiling; no research dir -> byte-identical", () => {
  const root = makeTempDir("pd-research-replay-");
  const log = `# Art log\n\n## 2026-10-01 — palette\n\nStatus: approved\n\n${"Keep it readable. ".repeat(150)}\n`;
  mkdirSync(join(root, ".playdreams/var/jen"), { recursive: true });
  writeFileSync(join(root, ART_LOG), log);
  writeFileSync(join(root, GAME_MEMORY), `# Memory\n${"- pinned fact\n".repeat(80)}`);
  writeNote(root, "jen", "store-video", NOTE({ body: BODY }));
  const full = gatherSources("jen", { root, now: NOW }).block;
  assert.ok(full.length <= REPLAY_CEILING, "full log + pinned + index stay within the ceiling");
  writeFileSync(join(root, GAME_MEMORY), "# Memory\n- one pinned fact\n");
  const after = gatherSources("jen", { root, now: NOW }).block;
  assert.ok(after.length <= REPLAY_CEILING);
  assert.ok(after.includes(INDEX_HEADER));
  assert.ok(after.includes("store-video — Under thirty seconds"));
  assert.equal(after.includes("BODY-SENTINEL"), false);
  const plain = makeTempDir("pd-research-none-");
  const a = projectAgentMemory({ agent: "jen", logContent: log, memoryContent: "", now: NOW });
  const b = projectAgentMemory({
    agent: "jen",
    logContent: log,
    memoryContent: "",
    now: NOW,
    research: researchIndex(plain, "jen", { now: NOW }).text,
  });
  assert.equal(a.block, b.block, "no research dir -> the block is unchanged byte for byte");
});

test("the inventory holds slugs, questions, summaries, URLs and titles; echoes are found", () => {
  const root = notes(1, "dani");
  const inv = researchInventory(root);
  assert.equal(inv.ok, true);
  const kinds = new Set(inv.tokens.map((t) => t.kind));
  for (const k of ["slug", "question", "summary", "url", "title"])
    assert.ok(kinds.has(`research-${k}`), k);
  assert.equal(researchEcho("a plain friction note about the hook", inv.tokens), null);
  assert.equal(researchEcho("see note-01 for this", inv.tokens)?.kind, "research-slug");
  assert.equal(
    researchEcho("https://www.gdconf.com/report-2026 says so", inv.tokens)?.kind,
    "research-url",
  );
  assert.equal(
    researchEcho("per the GDC State of the Industry 2026 report", inv.tokens)?.kind,
    "research-title",
  );
  assert.deepEqual(researchInventory(makeTempDir("pd-research-empty-")), { ok: true, tokens: [] });
});
