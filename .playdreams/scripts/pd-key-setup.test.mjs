// The setup in _pd-key-setup.md, driven as the agent runs it (in-process lib/pd-key-login.mjs and
// lib/pd-key-detect.mjs) against the mock pd-auth. A script(answers) driver records every question it
// was asked. Each case: its own mock (alice and bob, each with an SSH key on GitHub), temp HOME,
// root and key file; canned ssh answers; no network, no real key.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { startMockPdAuth } from "./lib/pd-auth-mock.mjs";
import { detectLogin } from "./lib/pd-key-detect.mjs";
import { isPdKey, pendingPath, readKeyFile, writeKeyFile } from "./lib/pd-key-file.mjs";
import { ensure, loginStart, loginWait, status } from "./lib/pd-key-login.mjs";
import { FIX_LINES, fixLine } from "./lib/pd-key-reasons.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const ASK_USER = "Your GitHub username for PlayDreams access?";
const confirmQ = (l) => `Use GitHub account ${l} for PlayDreams access? (yes / other username)`;
const LEGACY = "a".repeat(64);
const GH_TOKEN = ["gho", "FAKE".repeat(9)].join("_");
const DOT_ENV = [".", "env"].join("");
const fakePub = () => `ssh-ed25519 ${randomBytes(51).toString("base64")}`;
const outputs = []; // every Result, line and question, checked for a key at the end

const sshRun = (agent) => (cmd, args) => {
  if (cmd === "ssh-add") return { status: 0, stdout: agent.join("\n"), stderr: "" };
  if (cmd === "ssh-keygen") {
    writeFileSync(`${args.at(-1)}.sig`, "SIG");
    return { status: 0, stdout: "", stderr: "" };
  }
  if (cmd === "icacls") return { status: 0, stdout: "", stderr: "" }; // the ACL step, faked as done
  return { status: null, stdout: "", stderr: "", error: new Error("ENOENT") };
};
// detect answers: {ssh: login, gh: login, remote: url}; `gh auth token` would leak GH_TOKEN.
const detectRun =
  (a = {}) =>
  (cmd, args) => {
    const ok = (stdout) => ({ status: 0, stdout: `${stdout}\n`, stderr: "" });
    if (cmd === "ssh" && a.ssh) return { status: 1, stdout: "", stderr: `Hi ${a.ssh}! You've…\n` };
    if (cmd === "gh" && args.join(" ").includes("auth token")) return ok(GH_TOKEN);
    if (cmd === "gh" && a.gh) return ok(a.gh);
    if (cmd === "git" && args.includes("remote") && a.remote) return ok(a.remote);
    return { status: 1, stdout: "", stderr: "" };
  };

// The agent's script: Setup (§9.1), or the update variant (§12.1), whose exit is always 0.
async function script(ctx, { answers = [], agent = [], update = false, detect } = {}) {
  const [asked, lines] = [[], []];
  const ask = (q) => asked.push(q) && answers.shift();
  const { root, env, keyFile, home, fetchFn } = ctx;
  const base = { root, env, fetchFn, keyFile, home, run: sshRun(agent) };
  const signIn = async (login) => {
    let r = await loginStart({ ...base, login });
    if (r.reason === "pending") {
      lines.push(`[pd-key] pending: ${r.url} ${r.code}`);
      ctx.mock.state.approve(ctx.approveAs ?? login);
      r = await loginWait({ ...base, budgetMs: 5000 });
    }
    return r.ok ? ensure(base) : r;
  };
  let r;
  if (!update) {
    r = await status(base);
    if (r.ok) r = await ensure(base);
    else if (r.reason === "missing")
      r = await signIn(readKeyFile(keyFile)?.identity?.login ?? ask(ASK_USER));
  } else {
    r = await ensure(base);
    if (r.reason === "needs-identity") {
      const hit = await detectLogin({ run: detectRun(detect), root });
      const a = String(ask(hit ? confirmQ(hit.login) : ASK_USER) ?? "").trim();
      const login = /^y(es)?$/i.test(a) && hit ? hit.login : /^(no?|)$/i.test(a) ? null : a;
      r = login ? await signIn(login) : { ok: false, reason: "declined", notes: [], lines: [] };
    }
  }
  if (r.ok) lines.push(`[pd-key] ok: key ${r.key_id}`);
  else lines.push(`[pd-key] ${r.reason}`, ...(r.fix ? [`Fix: ${r.fix}`] : []));
  outputs.push(JSON.stringify(r), ...lines, ...asked);
  return { r, asked, lines, exit: update || r.ok ? 0 : 1 };
}

const loginCalls = (ctx) => ctx.mock.requests.filter((q) => q.path.startsWith("/v1/login/"));
const putEnv = (ctx, v) => writeFileSync(join(ctx.root, DOT_ENV), `PLAYDREAMS_MCP_TOKEN=${v}\n`);
const io = (c) => ({ env: c.env, fetchFn: c.fetchFn });
async function issuedKey(ctx, login, pub) {
  const keyFile = join(makeTempDir("pdkey-other-"), "pd-key.json");
  const r = await loginStart({ ...io(ctx), login, run: sshRun([pub]), keyFile, home: ctx.home });
  assert.equal(r.ok, true, r.reason);
  return ctx.mock.state.keyOf(login);
}

const it = (name, fn) =>
  test(name, async () => {
    const [pub, bobPub] = [fakePub(), fakePub()];
    const mock = await startMockPdAuth({
      users: { alice: { id: 1, keys: [pub] }, bob: { id: 2, keys: [bobPub] } },
    });
    mock.state.interval = 0.05;
    const home = makeTempDir("pdkey-setup-");
    const root = join(home, "proj");
    mkdirSync(root, { recursive: true });
    const keyFile = join(home, ".playdreams", "auth", "pd-key.json");
    try {
      await fn({ mock, home, root, keyFile, env: {}, fetchFn: mock.fetchFn, bobPub }, pub);
    } finally {
      await mock.close();
    }
  });

describe("pd-key setup (§9.1)", { concurrency: 4 }, () => {
  it("allowlisted by SSH: one question, then a key", async (ctx, pub) => {
    const s = await script(ctx, { answers: ["alice"], agent: [pub] });
    assert.equal(s.r.reason, "ok");
    assert.deepEqual(s.asked, [ASK_USER]);
    assert.equal(readKeyFile(ctx.keyFile).identity.method, "ssh");
    assert.ok(isPdKey(readKeyFile(ctx.keyFile).key));
  });

  it("allowlisted by device, after SSH in the fallback order", async (ctx) => {
    const s = await script(ctx, { answers: ["alice"], agent: [fakePub()] });
    assert.equal(s.r.reason, "ok", s.r.fix);
    assert.equal(readKeyFile(ctx.keyFile).identity.method, "device");
    const paths = ctx.mock.requests.map((q) => q.path);
    const keys = paths.indexOf("/alice.keys");
    assert.ok(keys >= 0 && keys < paths.indexOf("/v1/login/start"), "SSH tried first");
    assert.ok(
      s.lines.some((l) => l.startsWith("[pd-key] pending: ")),
      "the code was relayed",
    );
  });

  it("not allowlisted stops with its fix and no browser step", async (ctx, pub) => {
    ctx.mock.state.users.alice.allowlisted = false;
    const s = await script(ctx, { answers: ["alice"], agent: [pub] });
    assert.equal(s.r.reason, "not-allowlisted");
    assert.equal(s.r.fix, fixLine("not-allowlisted", { login: "alice" }));
    assert.ok(!ctx.mock.requests.some((q) => q.path === "/v1/login/start"));
  });

  it("device code expired", async (ctx) => {
    ctx.mock.state.pollQueue.push("expired_token");
    const s = await script(ctx, { answers: ["alice"] });
    assert.equal(s.r.reason, "device-code-expired");
    assert.equal(s.r.fix, "Code expired. Re-run: pd-key.mjs login --github alice --start");
  });

  it("a poll without or with a wrong verifier is refused", async (ctx) => {
    const base = { ...io(ctx), keyFile: ctx.keyFile, run: sshRun([]), home: ctx.home };
    assert.equal((await loginStart({ ...base, login: "alice" })).reason, "pending");
    const p = readKeyFile(pendingPath(ctx.keyFile));
    const body = JSON.stringify({ login_id: p.login_id });
    const bare = await fetch(`${ctx.mock.url}/v1/login/poll`, { method: "POST", body });
    assert.equal(bare.status, 403);
    writeKeyFile(pendingPath(ctx.keyFile), { ...p, verifier: "wrong" }, { run: base.run });
    ctx.mock.state.approve("alice");
    const r = await loginWait({ ...base, budgetMs: 5000 });
    assert.equal(r.reason, "verifier-mismatch");
    assert.equal(r.fix, fixLine("verifier-mismatch", { login: "alice" }));
  });

  it("status lists the last 3 sign-ins and the source", async (ctx, pub) => {
    for (let i = 0; i < 4; i++) await issuedKey(ctx, "alice", pub);
    await script(ctx, { answers: ["alice"], agent: [pub] });
    const r = await status({ ...io(ctx), root: ctx.root, keyFile: ctx.keyFile, run: () => ({}) });
    assert.equal(r.reason, "ok");
    assert.equal(ctx.mock.state.signins("alice").length, 5);
    assert.equal(r.signins.length, 3);
    assert.equal(r.source, "user-file");
  });

  it("identity mismatch", async (ctx) => {
    ctx.approveAs = "bob";
    const s = await script(ctx, { answers: ["alice"] });
    assert.equal(s.r.reason, "identity-mismatch");
    assert.equal(s.r.fix, fixLine("identity-mismatch", { login: "alice" }));
    assert.equal(readKeyFile(ctx.keyFile)?.key, undefined);
  });

  it("already has a key: no question asked; a second machine gets the same key", async (ctx, pub) => {
    await script(ctx, { answers: ["alice"], agent: [pub] });
    const before = loginCalls(ctx).length;
    const s = await script(ctx, {});
    assert.equal(s.r.reason, "ok");
    assert.deepEqual(s.asked, []);
    assert.equal(loginCalls(ctx).length, before, "no new sign-in");
    const other = { ...ctx, keyFile: join(makeTempDir("pdkey-m2-"), "pd-key.json") };
    const m2 = await script(other, { answers: ["alice"], agent: [pub] });
    assert.equal(m2.r.key_id, readKeyFile(ctx.keyFile).key_id);
  });

  it("a rotated key gives its fix and asks nothing", async (ctx, pub) => {
    await script(ctx, { answers: ["alice"], agent: [pub] });
    const headers = { authorization: `Bearer ${readKeyFile(ctx.keyFile).key}` };
    await fetch(`${ctx.mock.url}/v1/rotate`, { method: "POST", headers });
    const s = await script(ctx, {});
    assert.equal(s.r.reason, "rotated");
    assert.equal(s.r.fix, fixLine("rotated", { login: "alice" }));
    assert.deepEqual(s.asked, []);
  });

  it("pd-auth unreachable; the username is remembered, not asked again", async (ctx, pub) => {
    ctx.mock.state.failWith = "unreachable";
    const s = await script(ctx, { answers: ["alice"], agent: [pub] });
    assert.equal(s.r.reason, "unreachable");
    assert.equal(s.r.fix, FIX_LINES.unreachable);
    ctx.mock.state.failWith = null;
    const again = await script(ctx, { agent: [pub] });
    assert.equal(again.r.reason, "ok");
    assert.deepEqual(again.asked, [], "the second run asks nothing");
  });

  it("no username: missing --github is refused before any sign-in", async (ctx) => {
    const s = await script(ctx, { answers: [] });
    assert.equal(s.r.reason, "missing-github");
    assert.equal(s.r.fix, FIX_LINES["missing-github"]);
    assert.deepEqual(loginCalls(ctx), []);
  });

  it("resolution order: OS env, then .env; a .env key alone is used and copied", async (ctx, pub) => {
    const alice = await issuedKey(ctx, "alice", pub);
    const bob = await issuedKey(ctx, "bob", ctx.bobPub);
    putEnv(ctx, bob.key);
    const os = await script({ ...ctx, env: { ...ctx.env, PLAYDREAMS_MCP_TOKEN: alice.key } }, {});
    assert.deepEqual([os.r.login, os.r.source], ["alice", "env"]);
    writeKeyFile(ctx.keyFile, {}, { run: sshRun([]) });
    const s = await script(ctx, {});
    assert.deepEqual([s.r.reason, s.r.source, s.r.login], ["ok", ".env", "bob"]);
    assert.deepEqual(s.asked, []);
    assert.equal(readKeyFile(ctx.keyFile).key, bob.key, "copied to the user file after whoami");
  });

  it("a rejected .env key gives its fix and no legacy fallback", async (ctx, pub) => {
    putEnv(ctx, (await issuedKey(ctx, "alice", pub)).key);
    ctx.mock.state.setStatus("alice", "removed");
    const s = await script(ctx, {});
    assert.equal(s.r.reason, "revoked");
    assert.equal(s.r.fix, FIX_LINES.revoked);
    assert.ok(!existsSync(ctx.keyFile));
    assert.ok(!/legacy|old asset-bank token/i.test(s.lines.join("\n")));
  });

  it("an old token in .env is not a key: setup signs in and never copies it", async (ctx, pub) => {
    putEnv(ctx, LEGACY);
    const s = await script(ctx, { answers: ["alice"], agent: [pub] });
    assert.equal(s.r.reason, "ok");
    assert.deepEqual(s.asked, [ASK_USER]);
    assert.ok(isPdKey(readKeyFile(ctx.keyFile).key));
    assert.ok(!ctx.mock.requests.some((q) => JSON.stringify(q).includes(LEGACY)));
  });
});

describe("pd-key on update (§12.1)", { concurrency: 4 }, () => {
  it("detect-login order: the ssh greeting is confirmed first", async (ctx, pub) => {
    const detect = { ssh: "alice", gh: "zed", remote: "https://github.com/org/x.git" };
    const s = await script(ctx, { update: true, answers: ["yes"], agent: [pub], detect });
    assert.deepEqual(s.asked, [confirmQ("alice")]);
    assert.equal(s.r.reason, "ok");
    assert.equal(readKeyFile(ctx.keyFile).identity.login, "alice", "saved to the user file");
    assert.ok(isPdKey(readKeyFile(ctx.keyFile).key));
  });

  it("the remote-owner hint needs confirmation; a typed username wins", async (ctx, pub) => {
    const detect = { remote: "git@github.com:some-org/game.git" };
    const s = await script(ctx, { update: true, answers: ["alice"], agent: [pub], detect });
    assert.deepEqual(s.asked, [confirmQ("some-org")]);
    assert.equal(s.r.login, "alice");
  });

  it("no yes and no username: no sign-in request, the update goes on", async (ctx) => {
    for (const answers of [[], ["no"]]) {
      const s = await script(ctx, { update: true, answers, detect: { gh: "alice" } });
      assert.deepEqual([s.exit, s.r.reason], [0, "declined"]);
    }
    const none = await script(ctx, { update: true, answers: [] });
    assert.deepEqual(none.asked, [ASK_USER]);
    assert.deepEqual(loginCalls(ctx), []);
  });

  it("the update step exits 0 when sign-in fails, and prints the fix", async (ctx, pub) => {
    ctx.mock.state.users.alice.allowlisted = false;
    const opts = { update: true, answers: ["yes"], agent: [pub], detect: { ssh: "alice" } };
    const na = await script(ctx, opts);
    assert.equal(na.exit, 0);
    assert.ok(na.lines.includes(`Fix: ${fixLine("not-allowlisted", { login: "alice" })}`));
    ctx.mock.state.failWith = "unreachable";
    const un = await script(ctx, { update: true, answers: ["alice"], agent: [pub] });
    assert.equal(un.exit, 0);
    assert.ok(un.lines.includes(`Fix: ${FIX_LINES.unreachable}`));
  });

  it("the gh token is never sent", async (ctx, pub) => {
    await script(ctx, { update: true, answers: ["yes"], agent: [pub], detect: { gh: "alice" } });
    assert.ok(ctx.mock.requests.length > 0);
    assert.ok(!JSON.stringify(ctx.mock.requests).includes(GH_TOKEN));
  });
});

test("no output carries a key", () => {
  assert.ok(outputs.length > 40, "the cases above ran");
  for (const o of outputs) assert.ok(!o.includes("pdk_"));
});
