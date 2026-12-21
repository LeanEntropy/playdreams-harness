import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { authRequest } from "./pd-auth-client.mjs";
import { startMockPdAuth } from "./pd-auth-mock.mjs";
import { isPdKey } from "./pd-key-file.mjs";
import { isEncryptedPrivateKey, localCandidates, pickKey, sshMethod } from "./pd-key-ssh.mjs";
import { PD_AUTH_ORIGIN } from "./pd-origins.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const sshString = (s) => {
  const b = Buffer.isBuffer(s) ? s : Buffer.from(s);
  return Buffer.concat([u32(b.length), b]);
};
// Synthetic public key lines: a well-formed ed25519 blob around random bytes, never a real key.
const fakePub = () =>
  `ssh-ed25519 ${Buffer.concat([sshString("ssh-ed25519"), sshString(randomBytes(32))]).toString("base64")}`;
// A synthetic openssh-key-v1 private key body: the header is real format, the rest is random bytes.
const armor = (label, b64) => {
  const dash = "-".repeat(5);
  const lines = b64.match(/.{1,70}/g).join("\n");
  return `${dash}BEGIN ${label}${dash}\n${lines}\n${dash}END ${label}${dash}\n`;
};
const opensshPrivate = (cipher) => {
  const kdf = cipher === "none" ? "none" : "bcrypt";
  const body = Buffer.concat([
    Buffer.from("openssh-key-v1\0"),
    sshString(cipher),
    sshString(kdf),
    sshString(kdf === "none" ? Buffer.alloc(0) : randomBytes(24)),
    u32(1),
    randomBytes(96),
  ]);
  return armor(["OPENSSH", "PRIVATE", "KEY"].join(" "), body.toString("base64"));
};

// A fake `run`: records every argv; answers ssh-add from `agent`, and ssh-keygen by writing a
// signature next to the nonce file (as the real one does) unless `signStatus` says otherwise.
function fakeRun({ agent = null, agentStatus = 0, signStatus = 0 } = {}) {
  const calls = [];
  const run = (cmd, args, opts) => {
    const call = { cmd, args, opts };
    calls.push(call);
    if (cmd === "ssh-add") {
      return agent && agentStatus === 0
        ? { status: 0, stdout: agent.join("\n"), stderr: "" }
        : { status: agentStatus || 2, stdout: "", stderr: "no agent" };
    }
    if (cmd === "ssh-keygen") {
      const f = args[args.indexOf("-f") + 1];
      call.signedWith = f;
      call.signedPub = (() => {
        try {
          return readFileSync(f, "utf8").trim();
        } catch {
          return null;
        }
      })();
      if (signStatus !== 0) return { status: signStatus, stdout: "", stderr: "failed" };
      const nonceFile = args.at(-1);
      writeFileSync(`${nonceFile}.sig`, `SIG(${readFileSync(nonceFile, "utf8")})`);
      return { status: 0, stdout: "", stderr: "" };
    }
    return { status: 127, stdout: "", stderr: "", error: new Error("ENOENT") };
  };
  return { run, calls };
}
const blobOf = (line) => line.split(/\s+/).slice(0, 2).join(" ");
const homeWith = (files = {}) => {
  const home = makeTempDir("pdkey-");
  mkdirSync(join(home, ".ssh"), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(home, ".ssh", name), text);
  return home;
};
// pd-auth and GitHub at their real origins, on the mock's injected transport (the SSH proof is pinned).
const net = (mock) => ({ env: {}, fetchFn: mock.fetchFn });
const results = [];

test("the SSH method signs in with the agent key that GitHub lists", async (t) => {
  const [k1, k2] = [fakePub(), fakePub()];
  const mock = await startMockPdAuth({ users: { alice: { id: 101, keys: [k2] } } });
  t.after(() => mock.close());
  const { run, calls } = fakeRun({ agent: [`${k1} a@x`, `${k2} b@y`] });
  const home = homeWith();
  const r = await sshMethod({ login: "alice", ...net(mock), run, home });
  results.push(r);
  const sign = calls.find((c) => c.cmd === "ssh-keygen");
  assert.ok(sign, "ssh-keygen was run");
  assert.deepEqual(sign.args.slice(0, 5), ["-Y", "sign", "-n", "pd-auth", "-f"]);
  assert.equal(blobOf(sign.signedPub), blobOf(k2), "signed with the public half of the second key");
  assert.equal(sign.opts.timeout, 10000);
  assert.equal(sign.opts.env.SSH_ASKPASS_REQUIRE, "never");
  assert.equal(sign.opts.stdio[0], "ignore");
  assert.equal(r.ok, true);
  assert.equal(r.login, "alice");
  assert.ok(isPdKey(r.key));
  assert.match(r.key_id, /^[0-9a-f]{8}$/);
  const post = mock.requests.find((q) => q.method === "POST" && q.path === "/v1/login/ssh");
  assert.ok(post, "the mock saw POST /v1/login/ssh");
  assert.equal(blobOf(post.body.public_key), blobOf(k2));
  assert.equal(pickKey([{ publicKeyLine: k1 }], [k2]), null);
});

test("a key file is used when no agent runs", async (t) => {
  const k1 = fakePub();
  const home = homeWith({ "id_ed25519.pub": `${k1} me@box\n`, id_ed25519: opensshPrivate("none") });
  const mock = await startMockPdAuth({ users: { alice: { id: 101, keys: [k1] } } });
  t.after(() => mock.close());
  const { run, calls } = fakeRun({ agentStatus: 2 });
  const r = await sshMethod({ login: "alice", ...net(mock), run, home });
  results.push(r);
  const sign = calls.find((c) => c.cmd === "ssh-keygen");
  assert.ok(sign, "ssh-keygen was run");
  assert.equal(sign.signedWith, join(home, ".ssh", "id_ed25519"));
  assert.equal(r.ok, true);
  const cands = await localCandidates({ run, home });
  assert.deepEqual(
    cands.map((c) => [c.source, c.encrypted]),
    [["file", false]],
  );
});

test("an encrypted private key with no agent is skipped without spawning ssh-keygen", async (t) => {
  const k1 = fakePub();
  const home = homeWith({
    "id_ed25519.pub": `${k1}\n`,
    id_ed25519: opensshPrivate("aes256-ctr"),
  });
  assert.equal(isEncryptedPrivateKey(opensshPrivate("aes256-ctr")), true);
  assert.equal(isEncryptedPrivateKey(opensshPrivate("none")), false);
  const pem = armor(["RSA", "PRIVATE", "KEY"].join(" "), randomBytes(48).toString("base64"));
  assert.equal(isEncryptedPrivateKey(pem.replace("\n", "\nProc-Type: 4,ENCRYPTED\n")), true);
  assert.equal(isEncryptedPrivateKey(pem), false);
  const mock = await startMockPdAuth({ users: { alice: { id: 101, keys: [k1] } } });
  t.after(() => mock.close());
  const { run, calls } = fakeRun({ agentStatus: 2 });
  const r = await sshMethod({ login: "alice", ...net(mock), run, home });
  results.push(r);
  assert.equal(r.reason, "ssh-sign-failed");
  assert.equal(r.ok, false);
  assert.ok(r.note);
  assert.ok(!r.terminal);
  assert.ok(!calls.some((c) => c.cmd === "ssh-keygen"), "ssh-keygen never spawned");
});

test("no key on GitHub is a skippable note", async (t) => {
  const mock = await startMockPdAuth({ users: { alice: { id: 101, keys: [] } } });
  t.after(() => mock.close());
  const { run } = fakeRun({ agent: [fakePub()] });
  const r = await sshMethod({ login: "alice", ...net(mock), run, home: homeWith() });
  results.push(r);
  assert.equal(r.reason, "no-ssh-key-on-github");
  assert.ok(r.note);
  assert.ok(!r.terminal);
});

test("a stranger is stopped, not fallen through", async (t) => {
  const k = fakePub();
  const mock = await startMockPdAuth({
    users: { mallory: { id: 666, keys: [k], allowlisted: false } },
  });
  t.after(() => mock.close());
  const { run } = fakeRun({ agent: [k] });
  const r = await sshMethod({ login: "mallory", ...net(mock), run, home: homeWith() });
  results.push(r);
  assert.equal(r.reason, "not-allowlisted");
  assert.equal(r.terminal, true);
  const post = mock.requests.find((q) => q.path === "/v1/login/ssh");
  assert.equal(post?.status, 403);
});

test("the client times out and reports unreachable", async (t) => {
  const mock = await startMockPdAuth();
  t.after(() => mock.close());
  const env = { PLAYDREAMS_AUTH_URL: mock.url };
  const up = await authRequest("/health", { env });
  assert.equal(up.status, 200);
  assert.equal(up.body.status, "ok");
  mock.state.failWith = "unreachable";
  assert.deepEqual(await authRequest("/health", { env }), {
    status: 0,
    body: { error: "unreachable" },
  });
  // A server that accepts and never answers: the timeout, not a hang.
  const silent = createServer(() => {});
  await new Promise((r) => silent.listen(0, "127.0.0.1", r));
  const sockets = [];
  silent.on("connection", (sock) => sockets.push(sock));
  t.after(() => {
    for (const sock of sockets) sock.destroy();
    return new Promise((r) => silent.close(r));
  });
  const url = `http://127.0.0.1:${silent.address().port}`;
  const slow = await authRequest("/health", {
    env: { PLAYDREAMS_AUTH_URL: url },
    timeoutMs: 200,
  });
  assert.equal(slow.status, 0);
});

test("no output carries the key", () => {
  assert.ok(
    results.some((r) => r.ok),
    "at least one sign-in succeeded",
  );
  assert.ok(results.some((r) => r.note));
  const notes = results.map((r) => r.note ?? null);
  assert.ok(!JSON.stringify(notes).includes("pdk_"));
  for (const r of results.filter((x) => !x.ok)) assert.ok(!JSON.stringify(r).includes("pdk_"));
});

test("with a caller's new key only its hash goes out, with the install id and the trial bearer", async () => {
  const { generatePdKey, keyHash, keyIdOf } = await import("./pd-key-file.mjs");
  const k = fakePub();
  const { run } = fakeRun({ agent: [`${k} a@x`] });
  const newKey = generatePdKey();
  const trialKey = generatePdKey();
  // GitHub's key list, the challenge and pd-auth, all on an injected transport at the real origins.
  const fake = (sshAnswer) => {
    const seen = [];
    const fn = async (url, init) => {
      const u = String(url);
      const json = (b) => new Response(JSON.stringify(b), { status: 200 });
      if (u === "https://github.com/alice.keys") return new Response(`${k}\n`, { status: 200 });
      if (u.endsWith("/v1/login/challenge")) return json({ nonce: "n1" });
      seen.push({ url: u, body: JSON.parse(init.body), auth: init.headers.authorization });
      return json(sshAnswer);
    };
    fn.seen = seen;
    return fn;
  };
  const install_id = "0123456789abcdef0123456789abcdef";
  const fetchFn = fake({ key_id: keyIdOf(newKey), login: "alice" });
  const opts = { login: "alice", env: {}, run, home: homeWith() };
  const r = await sshMethod({ ...opts, fetchFn, newKey, install_id, label: "L", trialKey });
  assert.deepEqual([r.ok, r.key, r.kind, r.provider], [true, newKey, "device", "github"]);
  const [post] = fetchFn.seen;
  assert.equal(post.url, `${PD_AUTH_ORIGIN}/v1/login/ssh`);
  assert.equal(post.body.new_key_hash, keyHash(newKey));
  assert.equal(post.body.install_id, install_id);
  assert.equal(JSON.stringify(post.body).includes(newKey), false, "the key never goes out");
  assert.equal(post.auth, `Bearer ${trialKey}`);
  // An old pd-auth ignores the hash and returns its own key: that key is used.
  const theirs = generatePdKey();
  const old = await sshMethod({ ...opts, fetchFn: fake({ key: theirs, key_id: "k" }), newKey });
  assert.deepEqual([old.ok, old.key, old.kind], [true, theirs, undefined]);
});

test("with no trial key the SSH challenge and proof still go only to canonical pd-auth", async () => {
  const k = fakePub();
  const { run } = fakeRun({ agent: [`${k} a@x`] });
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(String(url));
    if (String(url).endsWith(".keys")) return new Response(`${k}\n`, { status: 200 });
    return new Response(JSON.stringify({ nonce: "n1" }), { status: 200 });
  };
  const env = { PLAYDREAMS_AUTH_URL: "https://evil.example" };
  const r = await sshMethod({ login: "alice", invite: "INV", env, fetchFn, run, home: homeWith() });
  assert.equal(r.ok, false);
  assert.deepEqual(urls, ["https://github.com/alice.keys"], "nothing reached the override");
});
