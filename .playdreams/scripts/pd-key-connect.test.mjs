// `pd-key.mjs connect` and `logout` in-process, with an injected pd-auth transport and a `run` that
// finds no gh, SSH key or git login: no network, no real key, no browser.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { generatePdKey, readKeyFile, writeKeyFile } from "./lib/pd-key-file.mjs";
import { PD_USERS_ORIGIN } from "./lib/pd-origins.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HELP, main } from "./pd-key.mjs";

const START = {
  device_code: "D".repeat(43),
  user_code: "BCDF-GHJK",
  verification_uri: `${PD_USERS_ORIGIN}/connect`,
  verification_uri_complete: `${PD_USERS_ORIGIN}/connect?code=BCDF-GHJK`,
  interval: 0.05,
  expires_in: 600,
};
const nothing = () => ({ status: 1, stdout: "", stderr: "" });
function fakeAuth(
  claim = { status: 200, body: { key_id: "k1", account: "Ada", provider: "google" } },
) {
  const calls = [];
  const fn = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, auth: init.headers.authorization });
    const a =
      path === "/v1/connect/start"
        ? { status: 200, body: START }
        : path === "/v1/connect/claim"
          ? claim
          : { status: 200, body: { ok: true } };
    return new Response(JSON.stringify(a.body), { status: a.status });
  };
  fn.calls = calls;
  return fn;
}
function setup() {
  const home = makeTempDir("pdkey-cli-");
  const keyFile = join(home, "auth", "pd-key.json");
  const env = { PLAYDREAMS_MCP_TOKEN_FILE: keyFile, PLAYDREAMS_TEST_CHILD: "1" };
  const lines = [];
  const errs = [];
  const run = (argv, fetchFn) =>
    main([...argv, "--root", home], {
      env,
      run: nothing,
      fetchFn,
      out: (l) => lines.push(l),
      err: (l) => errs.push(l),
    });
  return { keyFile, lines, errs, run };
}

test("the help names connect and keeps login --github", () => {
  const text = HELP.join("\n");
  for (const f of [
    "connect",
    "--wait",
    "--no-browser",
    "--switch",
    "--github-device",
    "login --github",
  ]) {
    assert.ok(text.includes(f), f);
  }
});

test("connect --json in approve mode hands the code back at once; --wait finishes it", async () => {
  const c = setup();
  const fetchFn = fakeAuth();
  const code = await c.run(["connect", "--json", "--no-browser"], fetchFn);
  assert.equal(code, 3);
  const r = JSON.parse(c.lines.at(-1));
  assert.deepEqual([r.reason, r.mode, r.code], ["pending", "approve", "BCDF-GHJK"]);
  assert.equal(
    fetchFn.calls.some((x) => x.path === "/v1/connect/claim"),
    false,
  );
  const done = await c.run(["connect", "--wait", "--json"], fetchFn);
  assert.equal(done, 0);
  const ok = JSON.parse(c.lines.at(-1));
  assert.deepEqual([ok.ok, ok.account, ok.provider, ok.method], [true, "Ada", "google", "connect"]);
  assert.equal(readKeyFile(c.keyFile).kind, "device");
  assert.equal(c.lines.join("\n").includes("pdk_"), false, "no output carries a key");
});

test("connect without --json waits in the same call and prints the account", async () => {
  const c = setup();
  const code = await c.run(["connect", "--no-browser"], fakeAuth());
  assert.equal(code, 0);
  assert.match(c.lines.join("\n"), /enter BCDF-GHJK, then Approve/);
  assert.match(
    c.lines.join("\n"),
    /\[pd-key\] ok: signed in as Ada \(google\) \(key k1, via connect\)/,
  );
});

test("logout signs this device out and keeps the install id", async () => {
  const c = setup();
  const key = generatePdKey();
  const install_id = "0123456789abcdef0123456789abcdef";
  writeKeyFile(c.keyFile, { key, kind: "device", install_id });
  const fetchFn = fakeAuth();
  assert.equal(await c.run(["logout"], fetchFn), 0);
  assert.deepEqual(fetchFn.calls, [{ path: "/v1/devices/revoke-self", auth: `Bearer ${key}` }]);
  assert.match(c.lines.at(-1), /signed out of this device/);
  assert.deepEqual(readKeyFile(c.keyFile), { install_id, signout_gen: 1 });
});
