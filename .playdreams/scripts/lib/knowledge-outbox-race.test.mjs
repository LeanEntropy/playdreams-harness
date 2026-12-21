// 2.2 — the locked outbox append across PROCESSES: two node children race `nominate` on one
// fingerprint; the read-check-append runs under the outbox lock, so exactly one line lands.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { KNOWLEDGE_OUTBOX } from "../field-knowledge.mjs";
import { readCandidates } from "../lesson-events.mjs";
import { staged } from "./agent-lesson.fixtures.test.mjs";
import { readOutboxRows } from "./knowledge-outbox.mjs";
import { spawnEnvForTests } from "./test-tmp.mjs";

const OUTBOUND = pathToFileURL(join(import.meta.dirname, "agent-lesson-outbound.mjs")).href;

function child(root, id) {
  const code = `
    const { nominateCandidate } = await import(${JSON.stringify(OUTBOUND)});
    const { readCandidate } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "lesson-events.mjs")).href)});
    const c = readCandidate(${JSON.stringify(root)}, ${JSON.stringify(id)});
    const r = await nominateCandidate(${JSON.stringify(root)}, c);
    process.stdout.write(JSON.stringify(r));`;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ["--input-type=module", "-e", code], {
      windowsHide: true,
      env: spawnEnvForTests(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.on("close", (status) => resolve({ status, out }));
  });
}

test("two processes racing nominate on one fingerprint append exactly one outbox line", async () => {
  const root = await staged();
  rmSync(join(root, KNOWLEDGE_OUTBOX));
  const [c] = readCandidates(root);
  for (let round = 0; round < 3; round++) {
    rmSync(join(root, KNOWLEDGE_OUTBOX), { force: true });
    const [a, z] = await Promise.all([child(root, c.id), child(root, c.id)]);
    assert.equal(a.status, 0);
    assert.equal(z.status, 0);
    const results = [JSON.parse(a.out), JSON.parse(z.out)];
    assert.ok(
      results.every((r) => r.ok),
      JSON.stringify(results),
    );
    assert.equal(results.filter((r) => r.appended).length, 1, "exactly one appended");
    assert.equal(readOutboxRows(root).length, 1);
  }
});
