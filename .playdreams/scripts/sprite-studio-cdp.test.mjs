// launchPage's `profileRoot` (Phase 3): the studio's full-page capture keeps the Chrome profile in
// the project, and removes it when the page closes. A fake Chrome: no real browser in tests.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import { dirname, relative } from "node:path";
import { PassThrough } from "node:stream";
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
    url: "http://127.0.0.1:9/art-studio",
    token: "x-token",
    profileRoot,
    wait: "body",
    width: 800,
    height: 600,
    deps: fake,
  });
  assert.equal(r.ok, true);
  assert.ok(Buffer.from(r.png).equals(png));
  const methods = fake.calls.map((c) => c.method);
  const on = methods.indexOf("Page.enable");
  assert.ok(
    on >= 0 && on < methods.indexOf("Page.addScriptToEvaluateOnNewDocument"),
    "Chrome runs the sign-in script only once Page is enabled",
  );
  const given = methods.indexOf("Page.addScriptToEvaluateOnNewDocument");
  assert.ok(
    given >= 0 && given < methods.indexOf("Page.navigate"),
    "signed in before the page loads",
  );
  assert.match(
    fake.calls[given].params.source,
    /^if \(window === top\) .*x-token/,
    "no frame gets it",
  );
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

/** A child with real streams that answers like Chrome: messages end with a zero byte, in any pieces. */
function pipedChild(answer) {
  const child = Object.assign(new EventEmitter(), { kill() {} });
  const [write, read] = [new PassThrough(), new PassThrough()];
  child.stdio = [null, null, null, write, read];
  let text = "";
  write.on("data", (chunk) => {
    text += chunk;
    for (const part of text.split("\0").slice(0, -1)) answer(JSON.parse(part), child, read);
    text = text.slice(text.lastIndexOf("\0") + 1);
  });
  return child;
}

test("the page is driven over the child's own pipes, in pieces and with several messages at once", async () => {
  const options = [];
  const child = pipedChild(({ id, method }, _child, read) => {
    const result = { targetId: "t", sessionId: "s", result: { value: `${method} \u00e9` } };
    const bytes = Buffer.from(`{"method":"event"}\0${JSON.stringify({ id, result })}\0`);
    const cut = bytes.indexOf(0xc3) + 1; // inside a letter
    read.write(bytes.subarray(0, cut));
    read.write(bytes.subarray(cut));
  });
  const spawnFn = (_path, _args, o) => options.push(o) && child;
  const profileRoot = makeTempDir("ss-prof-");
  const r = await launchPage({ browser: FAKE_BROWSER, profileRoot, spawnFn });
  assert.equal(r.ok, true);
  assert.deepEqual(options[0].stdio.slice(3), ["pipe", "pipe"]);
  const all = await Promise.all([r.page.evaluate("1"), r.page.evaluate("2")]);
  assert.deepEqual(all, ["Runtime.evaluate \u00e9", "Runtime.evaluate \u00e9"]);
  const asked = r.page.evaluate("3");
  child.emit("exit", 1);
  await assert.rejects(r.page.evaluate("4"), /chrome ended/);
  await asked.catch(() => {});
  r.page.close();
});

test("a Chrome that ends or stays silent is a reason, and leaves no profile", async () => {
  const profileRoot = makeTempDir("ss-prof-");
  const start = (answer) =>
    launchPage({
      browser: FAKE_BROWSER,
      profileRoot,
      timeoutMs: 40,
      spawnFn: () => pipedChild(answer),
    });
  assert.match(
    (await start((_m, child) => child.emit("exit", 1))).reason,
    /did not start: .*ended/,
  );
  assert.match((await start(() => {})).reason, /did not start: no answer/);
  assert.deepEqual(readdirSync(profileRoot), []);
});
