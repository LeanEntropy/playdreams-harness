import assert from "node:assert/strict";
import { test } from "node:test";
import { makeRepo, STORE_DEPS } from "./lib/sprite-studio-take-fixture.mjs";
import { BROWSER_HINT, capture, pageUrl } from "./sprite-studio-capture.mjs";
import { cdpChromeArgs, parseDevToolsActivePort } from "./sprite-studio-cdp.mjs";
import { SCENARIOS } from "./sprite-studio-scenarios.mjs";

test("chrome starts headless on an ephemeral DevTools port with its own profile", () => {
  const args = cdpChromeArgs({
    browser: { path: "c", kind: "chrome" },
    userDataDir: "/p",
    width: 800,
    height: 600,
  });
  for (const a of [
    "--headless=new",
    "--remote-debugging-port=0",
    "--user-data-dir=/p",
    "--window-size=800,600",
  ])
    assert.ok(args.includes(a), a);
  const shell = cdpChromeArgs({
    browser: { path: "c", kind: "chrome-headless-shell" },
    userDataDir: "/p",
    width: 1,
    height: 1,
  });
  assert.equal(shell.includes("--headless=new"), false);
});

test("DevToolsActivePort is parsed strictly", () => {
  assert.deepEqual(parseDevToolsActivePort("41234\n/devtools/browser/abc\n"), {
    port: 41234,
    path: "/devtools/browser/abc",
  });
  for (const bad of [
    "",
    "x\n/devtools/browser/a",
    "70000\n/devtools/browser/a",
    "1234\n/elsewhere",
  ])
    assert.equal(parseDevToolsActivePort(bad), null, bad);
});

test("the page url carries the token in the fragment only", () => {
  assert.equal(
    pageUrl(5, "/art-studio?take=a/b/t-001", "tk"),
    "http://127.0.0.1:5/art-studio?take=a/b/t-001#t=tk",
  );
});

test("no browser is unverifiable, never a pass, and the hint names a browser to install", async () => {
  const { repo } = makeRepo("ss-capture-nobrowser-");
  const r = await capture({
    repoRoot: repo,
    path: "/art-studio",
    label: "x",
    deps: { discoverBrowser: () => null, storeDeps: STORE_DEPS },
  });
  assert.equal(r.verdict.status, "unverifiable");
  assert.match(BROWSER_HINT, /Chrome|Edge/);
  assert.match(BROWSER_HINT, /HARNESS_CHROME_BIN/);
});

test("every scenario names its phases, and every phase screenshot label is unique", () => {
  const labels = new Set();
  for (const [name, s] of Object.entries(SCENARIOS)) {
    const phases = s.phases({ repo: "/r", root: "/r/s" });
    assert.ok(phases.length > 0, name);
    for (const p of phases)
      if (p.label) {
        assert.equal(labels.has(p.label), false, p.label);
        labels.add(p.label);
      }
  }
});
