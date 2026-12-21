// The gh CLI sign-in: token read once with prompts off and never in argv, one request to the fixed
// origin with redirects refused, the hash of a locally made key, and no token in any result. The
// token reader (run) and the transport (fetchFn) are injected; nothing reaches gh or the network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isPdKey, keyHash } from "./pd-key-file.mjs";
import { GH_CONSENT, GH_LOGIN_URL, ghLoggedIn, ghMethod } from "./pd-key-gh.mjs";
import { isPdOrigin, PD_USERS_HOST, PD_USERS_ORIGIN } from "./pd-origins.mjs";

const TOKEN = `gho_${"x".repeat(36)}`;
const ID = "0123456789abcdef0123456789abcdef";

function fakeRun({ token = TOKEN, status = 0 } = {}) {
  const calls = [];
  const run = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (cmd === "gh" && args[1] === "token") return { status, stdout: `${token}\n` };
    if (cmd === "gh" && args[1] === "status") return { status };
    return { status: 127 };
  };
  run.calls = calls;
  return run;
}
function fakeFetch(answers) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const a = answers.shift();
    if (a === "network") throw new Error("ECONNRESET");
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
  };
  fn.calls = calls;
  return fn;
}

test("the login URL is a fixed PlayDreams origin, named in the consent line", () => {
  assert.equal(GH_LOGIN_URL, `${PD_USERS_ORIGIN}/v1/login/gh`);
  assert.ok(isPdOrigin(GH_LOGIN_URL));
  assert.ok(GH_CONSENT.includes(`sends your GitHub CLI token to ${PD_USERS_HOST} `));
  assert.ok(GH_CONSENT.includes("(retried once if the connection drops)"));
  assert.ok(!GH_CONSENT.includes("token once"), "never promises a single send");
  const src = readFileSync(new URL("./pd-key-gh.mjs", import.meta.url), "utf8");
  assert.equal(/env\.[A-Z_]*(URL|ORIGIN|HOST)/.test(src), false, "no variable picks the URL");
});

test("one request: token read with prompts off, hash of a new key, trial bearer, no redirects", async () => {
  const run = fakeRun();
  const trialKey = `pdk_${"T".repeat(43)}`;
  const fetchFn = fakeFetch([
    { status: 200, body: { key_id: "abcd1234", account: "ada", login: "ada" } },
  ]);
  const r = await ghMethod({ install_id: ID, label: "L", trialKey, env: {}, run, fetchFn });
  assert.deepEqual([r.ok, r.provider, r.account, r.key_id], [true, "github", "ada", "abcd1234"]);
  assert.ok(isPdKey(r.key));
  const [read] = run.calls;
  assert.deepEqual(read.args, ["auth", "token", "--hostname", "github.com"]);
  assert.equal(read.opts.env.GH_PROMPT_DISABLED, "1");
  assert.equal(read.opts.timeout, 10000);
  assert.equal(fetchFn.calls.length, 1);
  const [c] = fetchFn.calls;
  assert.equal(c.url, GH_LOGIN_URL);
  assert.equal(c.init.redirect, "error");
  assert.equal(c.init.headers.authorization, `Bearer ${trialKey}`);
  assert.deepEqual(c.body, {
    token: TOKEN,
    install_id: ID,
    new_key_hash: keyHash(r.key),
    label: "L",
  });
  assert.equal(JSON.stringify(r).includes(TOKEN), false);
});

test("a network failure resends the same request once; then it falls through", async () => {
  const fetchFn = fakeFetch(["network", "network"]);
  const r = await ghMethod({ install_id: ID, env: {}, run: fakeRun(), fetchFn });
  assert.deepEqual([r.ok, r.reason], [false, "unreachable"]);
  assert.equal(fetchFn.calls.length, 2);
  assert.deepEqual(fetchFn.calls[0].body, fetchFn.calls[1].body);
  assert.ok(r.note && !r.note.includes(TOKEN));
});

test("gh-token-invalid falls through with a note; a person-naming refusal stops", async () => {
  const bad = await ghMethod({
    install_id: ID,
    env: {},
    run: fakeRun(),
    fetchFn: fakeFetch([{ status: 401, body: { error: "gh-token-invalid" } }]),
  });
  assert.deepEqual([bad.ok, bad.reason, bad.terminal], [false, "gh-token-invalid", undefined]);
  assert.ok(!JSON.stringify(bad).includes(TOKEN));
  const stop = await ghMethod({
    install_id: ID,
    env: {},
    run: fakeRun(),
    fetchFn: fakeFetch([{ status: 403, body: { error: "suspended" } }]),
  });
  assert.deepEqual([stop.reason, stop.terminal], ["suspended", true]);
});

test("no gh, PLAYDREAMS_SIGNIN_GH=off, or a test runner without an injected run: no token read", async () => {
  const fetchFn = fakeFetch([]);
  const none = await ghMethod({ env: {}, run: fakeRun({ status: 1 }), fetchFn });
  assert.equal(none.reason, "gh-unavailable");
  const off = fakeRun();
  const r = await ghMethod({ env: { PLAYDREAMS_SIGNIN_GH: "off" }, run: off, fetchFn });
  assert.equal(r.reason, "gh-off");
  assert.equal(off.calls.length, 0);
  assert.equal(ghLoggedIn({ env: { PLAYDREAMS_SIGNIN_GH: "off" }, run: off }), false);
  const real = await ghMethod({ env: {}, fetchFn });
  assert.equal(real.reason, "gh-unavailable", "the real gh is never read under node --test");
  assert.equal(fetchFn.calls.length, 0);
  assert.equal(ghLoggedIn({ env: {}, run: fakeRun() }), true);
});
