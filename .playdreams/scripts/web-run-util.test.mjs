import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ASIDE } from "./lib/build-secrets.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  buildDist,
  launchChromium,
  loadPlaywright,
  MOBILE_VIEWPORT,
  parseFlags,
} from "./web-run-util.mjs";

test("parseFlags parses --flag value pairs", () => {
  const out = parseFlags(["--dir", "/abs/proto", "--label", "menu"]);
  assert.deepEqual(out, { dir: "/abs/proto", label: "menu" });
});

test("parseFlags treats declared bool flags as valueless", () => {
  const out = parseFlags(["--full", "--dir", "/p"], ["full"]);
  assert.deepEqual(out, { full: true, dir: "/p" });
});

test("parseFlags ignores bare positional args", () => {
  const out = parseFlags(["positional", "--mode", "dev"]);
  assert.deepEqual(out, { mode: "dev" });
});

test("MOBILE_VIEWPORT is the mandated touch pass (390x844 @3x, touch enabled)", () => {
  assert.equal(MOBILE_VIEWPORT.width, 390);
  assert.equal(MOBILE_VIEWPORT.height, 844);
  assert.equal(MOBILE_VIEWPORT.hasTouch, true);
  assert.equal(MOBILE_VIEWPORT.isMobile, true);
});

test("loadPlaywright errors clearly when the dir has no package.json", () => {
  const dir = makeTempDir("wru-nopkg-");
  try {
    assert.throws(() => loadPlaywright(dir), /no package\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadPlaywright errors clearly when Playwright is not installed in the prototype", () => {
  const dir = makeTempDir("wru-pkg-");
  try {
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "proto" }));
    assert.throws(() => loadPlaywright(dir), /Playwright not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildDist fails with key names when the build output carries a secret value", async () => {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { registryScrubNames } = await import("./lib/env-keys.mjs");
  const dir = makeTempDir("builddist-");
  const result = { scrub: registryScrubNames(), env: { OPENAI_API_KEY: "fake-canary-9e21aa" } };
  const run = () => {
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(join(dir, "dist", "index.js"), 'const k="fake-canary-9e21aa";');
    return { ok: true, exitCode: 0, output: "built" };
  };
  const r = buildDist(dir, { root: dir, guard: () => ({ ok: true, result }), run });
  assert.equal(r.ok, false);
  assert.match(r.output, /OPENAI_API_KEY in dist\/index\.js/);
  assert.deepEqual(
    [existsSync(join(dir, "dist")), existsSync(join(dir, ASIDE, "dist"))],
    [false, true],
  );
  assert.ok(!r.output.includes("fake-canary-9e21aa"));
});

test("buildDist refuses before building when the pre-check finds a client exposure", () => {
  let built = false;
  const dir = makeTempDir("builddist-pre-");
  const r = buildDist(dir, {
    root: dir,
    guard: () => ({
      ok: false,
      result: { scrub: new Set(), env: {} },
      findings: [{ key: "VITE_K", file: ".env", secret: "OPENAI_API_KEY", level: "sure" }],
    }),
    run: () => {
      built = true;
      return { ok: true, exitCode: 0, output: "" };
    },
  });
  assert.equal(r.ok, false);
  assert.equal(built, false);
  assert.match(r.output, /STOPPED: .*\n {2}- OPENAI_API_KEY in \.env \(VITE_K\)/);
});

test("buildDist reads every kind of file, names what it cannot read, and passes with no known secret", async () => {
  const { mkdirSync, symlinkSync } = await import("node:fs");
  const { registryScrubNames } = await import("./lib/env-keys.mjs");
  const CANARY = "fake-canary-51d7bb";
  const build = (env, make) => {
    const dir = makeTempDir("builddist-any-");
    const dist = path.join(dir, "dist");
    const result = { scrub: registryScrubNames(), env };
    const run = () => {
      mkdirSync(dist, { recursive: true });
      writeFileSync(path.join(dist, "index.html"), "ok");
      make(dist);
      return { ok: true, exitCode: 0, output: "built" };
    };
    const warnings = [];
    const warn = (text) => warnings.push(text);
    const r = buildDist(dir, { root: dir, warn, guard: () => ({ ok: true, result }), run });
    return { ...r, warnings: warnings.join() };
  };
  const KEY = { OPENAI_API_KEY: CANARY };
  const link = (dist) => symlinkSync(makeTempDir("bd-out-"), path.join(dist, "more"), "junction");
  const bin = build(KEY, (d) => writeFileSync(path.join(d, "level.bin"), `x${CANARY}`));
  assert.equal(bin.ok, false);
  assert.match(bin.output, /OPENAI_API_KEY in dist\/level\.bin/);
  assert.ok(!bin.output.includes(CANARY));
  const linked = build(KEY, link);
  assert.equal(linked.ok, true, "a finding of the scan itself is a warning");
  assert.match(linked.warnings, /more is a link/);
  assert.equal(build(KEY, () => {}).ok, true);
  for (const make of [() => {}, link]) {
    const none = build({}, make);
    assert.equal(none.ok, true, "nothing to look for: the build stands");
    assert.match(none.output, /secrets not verified/);
  }
});

test("a missing browser build: the newest installed one is used, else one clear line", async () => {
  const store = makeTempDir("browsers-");
  const wanted = path.join(store, "chromium-1161/chrome-win/chrome.exe");
  const tried = [];
  const chromium = {
    executablePath: () => wanted,
    launch: async ({ executablePath }) => {
      tried.push(executablePath);
      if (executablePath) return "browser";
      throw new Error(`browserType.launch: Executable doesn't exist at ${wanted}`);
    },
  };
  await assert.rejects(launchChromium({ chromium }), /After the user's yes.*playwright install/);
  const file = (n) =>
    path.join(store, `chromium_headless_shell-${n}/chrome-headless-shell-win64/chrome-headless-shell.exe`);
  for (const n of [999, 1259]) {
    mkdirSync(path.dirname(file(n)), { recursive: true });
    writeFileSync(file(n), "");
  }
  assert.equal(await launchChromium({ chromium }), "browser");
  assert.equal(tried.at(-1), file(1259));
  const broken = { ...chromium, launch: async () => Promise.reject(new Error("crashed")) };
  await assert.rejects(launchChromium({ chromium: broken }), /^Error: crashed$/);
});
