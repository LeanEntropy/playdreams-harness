// studio_jen_* tools, the studio_open `jen` block with its UX question, and host-verified link roles.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import test from "node:test";
import { credentialHash, withLock } from "../lib/studio-jen-state.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { JEN_ASK, jenBlock, jenTools, withJenStatus } from "./jen-tools.mjs";
import { createLinkHub } from "./link-hub.mjs";
import { roleOf } from "./link-roles.mjs";

const tmp = () => makeTempDir("jen-tools-");
const CRED = "a".repeat(64);
const activeState = (root, gen = 3) =>
  withLock(root, (s) => ({
    state: {
      ...s,
      generation: gen,
      active: { generation: gen, credentialHash: credentialHash(CRED), claudePid: 500 },
      orchestrator: { claudePid: 77 },
    },
  }));

test("roles: only the current generation's credential on the leased pid is jen; a role claim is ignored", () => {
  const root = tmp();
  try {
    activeState(root);
    assert.equal(roleOf(root, { claudePid: 500, launch: `3.${CRED}` }), "jen");
    assert.equal(roleOf(root, { claudePid: 501, launch: `3.${CRED}` }), null, "another pid");
    assert.equal(roleOf(root, { claudePid: 500, launch: `2.${CRED}` }), null, "an old generation");
    assert.equal(roleOf(root, { claudePid: 500, launch: `3.${"b".repeat(64)}` }), null);
    assert.equal(roleOf(root, { claudePid: 500, role: "jen" }), null, "a self-claimed role");
    assert.equal(roleOf(root, { claudePid: 77 }), "orchestrator");
    const hub = createLinkHub({ home: root });
    const link = hub.register({ linkId: "lnk_j", claudePid: 500, launch: `3.${CRED}` });
    assert.equal(link.role, "jen");
    assert.ok(!JSON.stringify(hub.list()).includes(CRED), "the credential is never stored");
    let t = 0;
    const late = tmp();
    const hub2 = createLinkHub({ home: late, now: () => t });
    hub2.register({ linkId: "lnk_m", claudePid: 77 });
    assert.equal(hub2.list()[0].role, null, "no Jen yet");
    activeState(late);
    t = 5_000;
    assert.equal(hub2.list()[0].role, "orchestrator", "Jen opened after main registered");
    rmSync(late, { recursive: true, force: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("studio_open gains jen.ask while Jen is absent; a decline silences it for 12 h", async () => {
  const root = tmp();
  try {
    const call = async () => ({ structuredContent: { opened: true, listener: { spawn: true } } });
    const wrapped = withJenStatus(call, root, null);
    const r = await wrapped("studio_open", {}, {});
    assert.equal(r.structuredContent.jen.ask, JEN_ASK);
    assert.equal(r.structuredContent.jen.onYes, "studio_jen_open");
    assert.equal(r.structuredContent.listener.spawn, true, "no Jen: the listener path stays");
    const status = jenTools({ root, runtime: null }).find((t) => t.name === "studio_jen_status");
    status.handler({ decline: true });
    assert.equal(jenBlock(root).ask, undefined);
    assert.equal(jenBlock(root, { now: () => Date.now() + 13 * 3600_000 }).ask, JEN_ASK);
    const off = jenBlock(root, {
      config: { studio: { jen: { offerOnStudioOpen: false } } },
      now: () => Date.now() + 13 * 3600_000,
    });
    assert.equal(off.ask, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a running Jen owns the chat: studio_open spawns no listener and asks nothing", async () => {
  const root = tmp();
  try {
    withLock(root, (s) => ({
      state: {
        ...s,
        generation: 1,
        pending: { ticketId: "x", generation: 1, expiresAt: Date.now() + 60_000 },
      },
    }));
    const call = async () => ({ structuredContent: { opened: true, listener: { spawn: true } } });
    const r = await withJenStatus(call, root, null)("studio_open", {}, {});
    assert.equal(r.structuredContent.jen.state, "starting");
    assert.equal(r.structuredContent.jen.ask, undefined);
    assert.equal(r.structuredContent.listener.spawn, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("studio_jen_open passes the caller and reports errors without throwing", async () => {
  const seen = [];
  const open = async (_root, o) => {
    seen.push(o);
    return { ok: false, error: "no terminal", manual: "node x" };
  };
  const t = jenTools({ root: "/r", runtime: null, env: { CLAUDE_PID: "1234" }, open }).find(
    (x) => x.name === "studio_jen_open",
  );
  const r = await t.handler({ resume_id: "s1" });
  assert.deepEqual(r, { ok: false, error: "no terminal", manual: "node x" });
  assert.equal(seen[0].caller.claudePid, 1234);
  assert.equal(seen[0].resumeId, "s1");
});
