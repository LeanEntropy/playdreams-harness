// launchPage's `profileRoot` (Phase 3): the studio's full-page capture keeps the Chrome profile in
// the project, and removes it when the page closes. A fake Chrome: no real browser in tests.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { dirname, relative } from "node:path";
import { test } from "node:test";
import { FAKE_BROWSER, fakeChrome } from "./lib/fake-cdp-chrome.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { captureUrl } from "./sprite-studio-capture.mjs";
import { launchPage } from "./sprite-studio-cdp.mjs";

const png = encodePng({ width: 2, height: 2, data: new Uint8Array(16) });

test("launchPage with profileRoot puts the profile there and removes it on close", async () => {
  const profileRoot = makeTempDir("ss-prof-");
  const fake = fakeChrome({ png });
  const r = await launchPage({ browser: FAKE_BROWSER, profileRoot, ...fake });
  assert.equal(r.ok, true);
  assert.equal(dirname(fake.profiles[0]), profileRoot);
  assert.ok(existsSync(fake.profiles[0]));
  r.page.close();
  assert.ok(!existsSync(fake.profiles[0]));
  assert.equal(fake.children[0].killed, true);
  assert.deepEqual(readdirSync(profileRoot), []);
});

test("captureUrl navigates, waits for the selector and returns the screenshot bytes", async () => {
  const profileRoot = makeTempDir("ss-prof-");
  const fake = fakeChrome({ png });
  const r = await captureUrl({
    url: "http://127.0.0.1:9/sprite-studio#t=x",
    profileRoot,
    wait: "body",
    width: 800,
    height: 600,
    deps: fake,
  });
  assert.equal(r.ok, true);
  assert.ok(Buffer.from(r.png).equals(png));
  const methods = fake.calls.map((c) => c.method);
  assert.ok(methods.includes("Page.navigate"));
  assert.ok(methods.includes("Page.captureScreenshot"));
  assert.equal(relative(profileRoot, dirname(fake.profiles[0])), "");
  assert.deepEqual(readdirSync(profileRoot), []);
});

test("captureUrl without a browser is unavailable, and spawns nothing", async () => {
  const r = await captureUrl({
    url: "http://127.0.0.1:9/",
    profileRoot: makeTempDir("ss-prof-"),
    deps: { discoverBrowser: () => null },
  });
  assert.equal(r.ok, false);
  assert.match(r.reason, /no headless Chrome/);
});
