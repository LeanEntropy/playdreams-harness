import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { buildDist, loadPlaywright, MOBILE_VIEWPORT, parseFlags } from "./web-run-util.mjs";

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
  const r = buildDist(dir, { guard: () => ({ ok: true, result }), run });
  assert.equal(r.ok, false);
  assert.match(r.output, /OPENAI_API_KEY in index\.js/);
  assert.ok(!r.output.includes("fake-canary-9e21aa"));
});

test("buildDist refuses before building when the pre-check finds a client exposure", () => {
  let built = false;
  const r = buildDist("unused", {
    guard: () => ({
      ok: false,
      error: "[env] CLIENT EXPOSURE — VITE_K in .env: references OPENAI_API_KEY",
    }),
    run: () => {
      built = true;
      return { ok: true, exitCode: 0, output: "" };
    },
  });
  assert.equal(r.ok, false);
  assert.equal(built, false);
  assert.match(r.output, /CLIENT EXPOSURE/);
});
