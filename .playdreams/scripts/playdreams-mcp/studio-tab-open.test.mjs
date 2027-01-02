// How a studio tab is opened (review 2026-12-24): on Windows a one-time code is on no command line, where
// a game's own code in the protected Godot could read it. Every browser here is a stand-in.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "../lib/env-child.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { secretFolder } from "../lib/windows-private-file.mjs";
import { systemTool } from "../lib/windows-tools.mjs";
import { createStudioApp } from "./studio-app.mjs";
import { browserArgv, openStudioTab, ownFolder } from "./studio-tab-open.mjs";
import { httpRequest, ignoredStoreDeps, makeProject } from "./studio-testkit.mjs";

const skip = process.platform !== "win32" && "Windows paths";
const CODE = "ab".repeat(32);
const URL_ = `http://127.0.0.1:5000/art-studio/keys?code=${CODE}&edit=w-main#env`;
const BROWSER = `"${process.execPath}" --single-argument %1`;

function setup(over = {}) {
  const dir = makeTempDir("tab-open-");
  const started = [];
  const spawnImpl = (cmd, args, options) => {
    started.push({ cmd, args, options });
    return { on() {}, unref() {} };
  };
  const options = { platform: "win32", spawnImpl, folder: () => dir, commands: () => [BROWSER] };
  return { dir, started, open: (url = URL_) => openStudioTab(url, { ...options, ...over }) };
}

test("on Windows the browser gets a path, and only the page there has the code", {
  skip,
}, async () => {
  const s = setup();
  const remove = await s.open();
  const [{ cmd, args }] = s.started;
  assert.equal(cmd, process.execPath);
  assert.equal(JSON.stringify(args).includes(CODE), false);
  assert.equal(args[0], "--single-argument");
  const path = fileURLToPath(args[1]);
  const page = readFileSync(path, "utf8");
  assert.match(page, new RegExp(`name="code" value="${CODE}"`));
  assert.match(
    page,
    /method="post" action="http:\/\/127\.0\.0\.1:5000\/art-studio\/keys\?edit=w-main#env"/,
  );
  assert.doesNotMatch(/<title>(.*?)<\/title>/.exec(page)[1], /[0-9a-f]{8}/);
  remove();
  assert.equal(existsSync(path), false);
  remove(); // twice is fine
});

test("a program that may not look up the user says so and opens nothing", async () => {
  const refuses = () => {
    throw new Error("uv_os_get_passwd returned ENOMEM"); // seen inside Codex's sandbox
  };
  const s = setup({ folder: () => ownFolder(refuses) });
  await assert.rejects(
    async () => s.open(),
    /was not opened: .*outside it, or use the studio_open/,
  );
  assert.equal(s.started.length, 0);
});

test("an unused page goes with its code, and so do those of a studio that ended", {
  skip,
}, async () => {
  const s = setup({ keepMs: 30 });
  const old = join(s.dir, `open-${"0".repeat(24)}.html`);
  const young = join(s.dir, `open-${"1".repeat(24)}.html`);
  for (const path of [old, young, join(s.dir, "x.token.part")]) writeFileSync(path, "x");
  utimesSync(old, 1, 1);
  await s.open();
  assert.equal(existsSync(old), false);
  assert.equal(readdirSync(s.dir).length, 3);
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(readdirSync(s.dir).sort(), [young.slice(s.dir.length + 1), "x.token.part"]);
});

test("nothing is opened, and it says why, when the code cannot be hidden or no browser is found", {
  skip,
}, async () => {
  for (const [over, text] of [
    [{ folder: () => null }, /could not be hidden from other programs.*PowerShell/],
    [{ commands: () => ["", "%1"] }, /no browser was found.*Chrome, Edge or Firefox/],
  ]) {
    const s = setup(over);
    await assert.rejects(s.open(), (e) => e.code === "OPEN_FAILED" && text.test(e.message));
    assert.deepEqual([s.started, readdirSync(s.dir)], [[], []]);
  }
});

test("the commands of Chrome, Edge and Firefox are understood, and nothing else is run", () => {
  const stat = () => ({ isFile: () => true });
  const argv = (command) => browserArgv(command, "file:///p.html", { stat });
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  assert.deepEqual(argv(`"${edge}" --single-argument %1`), [
    edge,
    ["--single-argument", "file:///p.html"],
  ]);
  const fox = "C:\\Program Files\\Mozilla Firefox\\firefox.exe";
  assert.deepEqual(argv(`"${fox}" -osint -url "%1"`), [fox, ["-osint", "-url", "file:///p.html"]]);
  assert.deepEqual(argv("C:\\b.exe"), ["C:\\b.exe", ["file:///p.html"]]);
  for (const bad of ["", "firefox.exe %1", "\\\\host\\b.exe %1", "C:\\b.cmd %1"])
    assert.equal(argv(bad), null, bad);
  assert.equal(browserArgv("C:\\none\\b.exe %1", "x"), null, "it must be there");
});

test("Mac and Linux open the address itself", async () => {
  for (const [platform, cmd] of [
    ["darwin", "open"],
    ["linux", "xdg-open"],
  ]) {
    const s = setup({ platform, folder: () => assert.fail("not asked") });
    await s.open();
    assert.deepEqual([s.started[0].cmd, s.started[0].args], [cmd, [URL_]]);
  }
});

test("the real folder closes the page to low-integrity programs", { skip }, async () => {
  const s = setup({ folder: () => secretFolder(makeTempDir("tab-open-")) });
  const remove = await s.open();
  const { file, options } = systemTool("icacls");
  const path = fileURLToPath(s.started[0].args[1]);
  const { stdout } = spawnSync(file, [path], { ...options, encoding: "utf8" });
  remove();
  assert.match(stdout, /:(\([A-Z]+\))*\([A-Z,]*\bNR\b[A-Z,]*\)\s*$/m);
});

test("studio_open to a signed-in page: the posted code gives a new one, and the file is gone", {
  skip,
}, async () => {
  const s = setup();
  const app = await createStudioApp({
    root: makeProject(),
    generation: "g1",
    hostLinkId: "lnk_h1",
    storeDeps: ignoredStoreDeps,
    isAlive: () => true,
    login: null,
    osEnvSnapshot: {},
    opener: (url) => s.open(url),
  });
  const origin = `http://127.0.0.1:${app.port}`;
  const post = (path, type, body, from) =>
    fetch(origin + path, { method: "POST", headers: { "content-type": type, origin: from }, body });
  const redeem = (code) =>
    httpRequest(app.port, {
      method: "POST",
      path: "/api/bootstrap",
      headers: { origin, "content-type": "application/json" },
      body: { code },
    });
  try {
    await app.invoke("studio_open", {}, { via: "mcp", linkId: "lnk_a" });
    const code = /value="([0-9a-f]{64})"/.exec(
      readFileSync(fileURLToPath(s.started[0].args[1]), "utf8"),
    )[1];
    const form = "application/x-www-form-urlencoded";
    for (const [type, body, from] of [
      [form, `code=${code}`, origin],
      [form, `code=${code}`, "https://evil.example"],
      ["text/plain", `code=${code}`, "null"],
      [form, `code=${code}${"0".repeat(300)}`, "null"],
      [form, "code=<script>", "null"],
    ])
      assert.equal((await post("/art-studio/gallery", type, body, from)).status, 405, from);
    assert.equal(readdirSync(s.dir).length, 1, "still unused");

    const answer = await post("/art-studio/gallery", form, `code=${code}`, "null");
    assert.deepEqual([answer.status, answer.headers.get("cache-control")], [200, "no-store"]);
    const html = await answer.text();
    assert.equal(html.includes(code), false);
    assert.deepEqual(readdirSync(s.dir), [], "the file is gone");
    const own = /const given = "([0-9a-f]{64})"/.exec(html)[1];
    assert.equal((await redeem(code)).json.code, "ALREADY_USED");
    const signedIn = await redeem(own);
    assert.deepEqual([signedIn.status, signedIn.json.openerLinkId], [200, "lnk_a"]);
    assert.equal((await redeem(own)).status, 410);

    // Somebody was faster: the page keeps the used code, and its sign-in says what to do.
    const late = await (await post("/art-studio/gallery", form, `code=${code}`, "null")).text();
    assert.equal(/const given = "([0-9a-f]{64})"/.exec(late)[1], code);
    const told = (await redeem(code)).json.error;
    assert.match(told, /another program may have signed in: close every session and terminal/);
  } finally {
    await app.close();
  }
});
