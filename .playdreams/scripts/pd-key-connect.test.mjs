// `pd-key.mjs connect` and `logout` in-process, with an injected pd-auth transport and a `run` that
// spawns nothing: no network, no real key, no browser.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { generatePdKey, readKeyFile, writeKeyFile } from "./lib/pd-key-file.mjs";
import { PD_USERS_ORIGIN } from "./lib/pd-origins.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { connectUrlOk, HELP, main, openConnectPage, parseArgs, RETIRED_LINE } from "./pd-key.mjs";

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
  start = START,
) {
  const calls = [];
  const fn = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, auth: init.headers.authorization });
    const a =
      path === "/v1/connect/start"
        ? { status: 200, body: start }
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
  // DISPLAY: a Linux host without one is headless, where connect hands back a code instead.
  const env = { PLAYDREAMS_MCP_TOKEN_FILE: keyFile, PLAYDREAMS_TEST_CHILD: "1", DISPLAY: ":0" };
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

test("the help names connect and no retired sign-in method", () => {
  const text = HELP.join("\n");
  for (const f of ["connect", "--wait", "--no-browser", "--switch", "Google or GitHub"]) {
    assert.ok(text.includes(f), f);
  }
  for (const f of ["login", "--github", "--allow-gh", "detect-login", "SSH"]) {
    assert.ok(!text.includes(f), f);
  }
});

test("connect --allow-gh signs in on the website only, with a note; --github-device is refused", async () => {
  const c = setup();
  const auth = fakeAuth();
  const code = await c.run(["connect", "--allow-gh", "--json"], auth);
  assert.equal(code, 0);
  assert.match(c.errs[0], /^\[pd-key\] note: --allow-gh is ignored: sign-in is website-only now/);
  const paths = auth.calls.map((x) => x.path);
  assert.equal(paths[0], "/v1/connect/start");
  assert.ok(
    paths.every((x) => x.startsWith("/v1/connect/")),
    `only the website flow ran: ${paths}`,
  );
  const d = setup();
  const none = fakeAuth();
  assert.equal(await d.run(["connect", "--github-device"], none), 2);
  assert.deepEqual(d.errs, [RETIRED_LINE]);
  assert.equal(none.calls.length, 0);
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

test("a valued flag never swallows a following option (sol S6)", async () => {
  assert.deepEqual(parseArgs(["connect", "--github", "--no-browser"]), {
    cmd: "connect",
    flags: { github: true, "no-browser": true },
    missing: ["github"],
  });
  assert.deepEqual(parseArgs(["connect", "--invite", "abc"]).flags, { invite: "abc" });
  const a = setup();
  const none = fakeAuth();
  assert.equal(await a.run(["connect", "--invite", "--github-device"], none), 2);
  assert.deepEqual(a.errs, [RETIRED_LINE]);
  assert.equal(none.calls.length, 0, "refused before any request");
  const b = setup();
  const code = await b.run(["connect", "--github", "--no-browser", "--json"], fakeAuth());
  assert.equal(code, 3);
  assert.equal(JSON.parse(b.lines.at(-1)).mode, "approve", "the browser opt-out is kept");
  assert.match(b.errs[0], /--github is ignored/);
});

test("--root with no value is reported, never read as the next option", async () => {
  const errs = [];
  const code = await main(["status", "--root", "--json"], {
    env: { PLAYDREAMS_TEST_CHILD: "1" },
    out: () => {},
    err: (l) => errs.push(l),
  });
  assert.equal(code, 2);
  assert.deepEqual(errs, ["[pd-key] --root needs a value"]);
});

test("retirement wins over --help for a retired command", async () => {
  for (const argv of [
    ["login", "--help"],
    ["detect-login", "-h"],
    ["--help", "--github-device"],
  ]) {
    const out = [];
    const errs = [];
    const code = await main(argv, { env: {}, out: (l) => out.push(l), err: (l) => errs.push(l) });
    assert.deepEqual([code, errs, out], [2, [RETIRED_LINE], []], argv.join(" "));
  }
  const out = [];
  assert.equal(await main(["connect", "--help"], { env: {}, out: (l) => out.push(l) }), 0);
  assert.deepEqual(out, HELP);
});

test("connect --switch opens the switch URL in the browser, as data with no shell (sol S7)", async () => {
  const home = makeTempDir("pdkey-switch-");
  const env = { PLAYDREAMS_MCP_TOKEN_FILE: join(home, "auth", "pd-key.json"), DISPLAY: ":0" };
  const opened = [];
  const go = (start) =>
    main(["connect", "--switch", "--root", home], {
      env,
      run: nothing,
      fetchFn: fakeAuth(undefined, start),
      out: () => {},
      err: () => {},
      open: (url) => opened.push(url),
    });
  assert.equal(await go(START), 0);
  assert.deepEqual(opened, [`${START.verification_uri_complete}&switch=1`]);
  assert.equal(connectUrlOk(opened[0]), true);
  for (const bad of [
    "https://evil.test/connect?code=X&switch=1",
    `${PD_USERS_ORIGIN}/account?code=X`,
    `${PD_USERS_ORIGIN.replace("https:", "http:")}/connect?code=X`,
    `${PD_USERS_ORIGIN.replace("https://", "https://user@")}/connect?code=X`,
    "javascript:alert(1)",
  ]) {
    assert.equal(connectUrlOk(bad), false, bad);
  }
  opened.length = 0;
  const evil = { ...START, verification_uri_complete: "https://evil.test/connect?code=X" };
  rmSync(join(home, "auth"), { recursive: true, force: true });
  assert.equal(await go(evil), 0);
  assert.deepEqual(opened, [], `a URL off the connect page is never opened: ${opened}`);
});

test("the browser opener passes the URL as one argv element with no shell", () => {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { on() {}, unref() {} };
  };
  const url = `${PD_USERS_ORIGIN}/connect?code=BCDF-GHJK&switch=1`;
  for (const platform of ["win32", "darwin", "linux"])
    openConnectPage(url, { spawnImpl, platform });
  assert.deepEqual(
    calls.map((c) => [c.cmd, c.args.at(-1), c.opts.shell]),
    [
      ["rundll32.exe", url, undefined],
      ["open", url, undefined],
      ["xdg-open", url, undefined],
    ],
  );
  openConnectPage("https://evil.test/connect", { spawnImpl, platform: "linux" });
  assert.equal(calls.length, 3, "an unexpected URL is never handed to the opener");
});
