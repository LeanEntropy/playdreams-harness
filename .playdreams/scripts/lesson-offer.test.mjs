// The automatic apply (1.1, 1.10): a staged lesson is applied at the next Stop with no question — the
// owner's log entry, then (when sendable) one outbox line; a check failure keeps it local with the
// reason; no CLI verb decides it; every crash point reruns to the same end state.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { approve } from "./lesson-apply.mjs";
import { parseVia, resolveApproval } from "./lesson-approve.mjs";
import { readCandidate, readCandidates, writeCandidate } from "./lesson-events.mjs";
import { applyStaged, RETRY_AFTER_MS } from "./lesson-offer.mjs";
import { VERBS } from "./lesson-verbs.mjs";
import {
  apply,
  NEUTRAL,
  NOW,
  project,
  put,
  run,
  stage,
  staged,
} from "./lib/agent-lesson.fixtures.test.mjs";
import { RETRY_AFTER_MS as HOOK_RETRY, lessonsNeedStop } from "./lib/agent-lesson-hooks.mjs";
import { readLines, WITHHELD } from "./lib/agent-lesson-store.mjs";
import { readOutbox } from "./lib/knowledge-outbox.mjs";
import { ENGINEERING_LOG, SCOPE_STATE } from "./paths.mjs";

const OUTBOX = ".playdreams/var/knowledge/outbox.jsonl";
const log = (root, rel = ENGINEERING_LOG) =>
  existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : "";
const entries = (root) => log(root).split(`> ${NEUTRAL}`).length - 1;

test("a staged sendable lesson: one entry in the owner's log, one outbox line, applied by auto", async () => {
  const root = await staged();
  assert.equal(entries(root), 1);
  const out = readOutbox(root);
  assert.equal(out.length, 1);
  assert.equal(out[0].meta.source, "agent");
  assert.equal(out[0].meta.proof, "unproven");
  assert.equal(out[0].record.evidence[0].outcome, "accepted");
  assert.equal(out[0].record.agent, "engineering");
  const [c] = readCandidates(root);
  assert.equal(c.status, "applied");
  assert.equal(c.approval.source, "auto");
  assert.equal(c.consent, undefined);
  for (const f of ["asks.jsonl", "decisions.jsonl", "declined.jsonl", ".salt"])
    assert.ok(!existsSync(join(root, ".playdreams/var/lessons", f)), f);
  const again = await apply(root);
  assert.deepEqual(again, [], "nothing left to apply");
  assert.equal(readOutbox(root).length, 1);
});

test("a proven lesson sends its class and outcome shipped, never the ev= ref", async () => {
  const root = await staged(`lesson: [method universal ev=feature:f-1] ${NEUTRAL}`);
  const [e] = readOutbox(root);
  assert.equal(e.meta.proof, "feature-done");
  assert.equal(e.record.evidence[0].outcome, "shipped");
  assert.ok(!readFileSync(join(root, OUTBOX), "utf8").includes("feature:f-1"));
});

test("a check failure at apply: the log entry stands, no outbox line, kb.sendable false, reason kept", async () => {
  const root = project();
  await stage(root, `lesson: [method universal] ${NEUTRAL}`);
  const s = JSON.parse(readFileSync(join(root, SCOPE_STATE), "utf8"));
  writeFileSync(
    join(root, SCOPE_STATE),
    JSON.stringify({ ...s, project: { name: "projectiles" } }),
  );
  const [r] = await apply(root);
  assert.equal(r.result, "withheld");
  assert.equal(entries(root), 1);
  assert.equal(readOutbox(root).length, 0);
  assert.equal(readCandidates(root)[0].kb.sendable, false);
  assert.equal(readLines(root, WITHHELD).length, 1);
  assert.deepEqual(await apply(root), [], "a local-only lesson is done");
});

test("a check failure at staging: applied locally, no outbox line, the reason in withheld.jsonl once", async () => {
  const root = project();
  const claim = "The f-1 arena wants pooled projectiles, because spikes stutter.";
  await stage(root, `lesson: [method universal] ${claim}`);
  assert.equal(readCandidates(root)[0].kb.sendable, false);
  const [r] = await apply(root);
  assert.equal(r.result, "withheld");
  assert.equal(log(root).split(`> ${claim}`).length - 1, 1);
  assert.equal(readOutbox(root).length, 0);
  const w = readLines(root, WITHHELD);
  assert.equal(w.length, 1);
  assert.match(w[0].reason, /project content/);
  await apply(root);
  assert.equal(readLines(root, WITHHELD).length, 1);
});

test("no CLI verb decides an agent lesson; `auto` is reachable only from the apply", async () => {
  const root = project();
  await stage(root, `lesson: [method universal] ${NEUTRAL}`);
  const [c] = readCandidates(root);
  assert.throws(() => approve(root, c.id, { by: "user", run }), /automatic path/);
  assert.throws(() => parseVia("auto"), /companion/);
  for (const v of ["approve", "reject", "promote", "publish", "close"])
    assert.throws(
      () => VERBS[v](root, { id: c.id, flags: { by: "user", reason: "x", via: "auto" } }),
      /agent lesson/,
      v,
    );
  for (const v of Object.keys(VERBS)) {
    try {
      VERBS[v](root, { id: c.id, flags: { by: "user", reason: "x", authored: "x", via: "auto" } });
    } catch {
      /* a refusal is the expected answer */
    }
    assert.equal(readCandidate(root, c.id)?.status, "proposed", v);
  }
  assert.throws(
    () => resolveApproval(root, { id: "L-1", kind: "session", role: "jen" }, { via: "auto" }),
    /only an agent lesson/,
  );
});

test("rollback withdraws an applied agent lesson locally; its unsent row then stays home", async () => {
  const root = await staged();
  const [c] = readCandidates(root);
  VERBS.rollback(root, { id: c.id, flags: { by: "user" } });
  assert.equal(readCandidate(root, c.id).status, "rolled-back");
  assert.equal(entries(root), 0);
  assert.deepEqual(await apply(root), []);
});

test("a failed apply (its route test fails) stays proposed with lastFailure and is retried a day later", async () => {
  const root = project();
  put(root, ".playdreams/scripts/design-verify.test.mjs", "");
  await stage(root, `lesson: [method universal] ${NEUTRAL}`, { subagentType: "civi" });
  const fail = () => ({ ok: false, argv: [], output: "boom" });
  const [r] = await apply(root, { run: fail });
  assert.equal(r.result, "failed");
  const c = readCandidates(root)[0];
  assert.equal(c.status, "proposed");
  assert.ok(c.lastFailure);
  assert.deepEqual(await apply(root), [], "no retry at the next Stop: the test does not re-run");
  assert.equal(
    lessonsNeedStop(root, undefined, Date.parse(NOW())),
    false,
    "the Stop check skips it",
  );
  const later = () => "2026-10-27T10:00:00.000Z";
  const [r2] = await apply(root, { now: later });
  assert.equal(r2.result, "applied");
  assert.equal(readCandidates(root)[0].status, "applied");
});

test("an injected fault is a typed result, never a throw", async () => {
  const root = project();
  await stage(root, `lesson: [method universal] ${NEUTRAL}`);
  const nodeFs = await import("node:fs");
  for (const k of ["appendFileSync", "writeFileSync", "readFileSync", "renameSync"]) {
    const boom = new Proxy(nodeFs, {
      get: (t, key) =>
        key === k
          ? () => {
              throw new Error("disk full");
            }
          : t[key],
    });
    const r = await applyStaged(root, { now: NOW, run, fsLike: boom });
    assert.ok(
      r.every((x) => ["failed", "withheld", "applied", "skipped"].includes(x.result)),
      `${k}: ${JSON.stringify(r)}`,
    );
  }
});

test("crash recovery: each durable point reruns to one log entry and one outbox line", async () => {
  const states = {
    "log written, status not": (root) => {
      const c = readCandidates(root)[0];
      writeCandidate(root, { ...c, status: "proposed" });
      writeFileSync(join(root, OUTBOX), "");
    },
    "applied, no outbox line": (root) => writeFileSync(join(root, OUTBOX), ""),
    "outbox written": () => {},
  };
  for (const [name, setup] of Object.entries(states)) {
    const root = await staged();
    setup(root);
    await apply(root);
    await apply(root);
    assert.equal(entries(root), 1, name);
    assert.equal(readOutbox(root).length, 1, name);
    assert.equal(readCandidates(root)[0].status, "applied", name);
  }
});

test("agent-lessons lists role, status, proof, flags and sendable or why not, and changes no file", async () => {
  const root = await staged();
  const { readdirSync, statSync } = await import("node:fs");
  const snap = () =>
    readdirSync(root, { recursive: true })
      .map((f) => `${f}:${statSync(join(root, f)).mtimeMs}:${statSync(join(root, f)).size}`)
      .sort()
      .join("\n");
  const before = snap();
  let lines = [];
  for (let i = 0; i < 5; i++) lines = VERBS["agent-lessons"](root, { flags: {} }).lines;
  assert.equal(snap(), before);
  assert.match(
    lines[0],
    /engineering {2}applied {2}proof=unproven {2}sendable {2}shared=pending-send/,
  );
  assert.ok(lines[0].includes(NEUTRAL));
});

test("the Stop check's retry delay mirrors the apply's", () => {
  assert.equal(HOOK_RETRY, RETRY_AFTER_MS);
});
