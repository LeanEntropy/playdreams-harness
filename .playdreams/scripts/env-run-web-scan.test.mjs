// env-run --web: after a build, dist/ is scanned whole. Every kind of file is read, a file that
// cannot be is a warning that names it, and a project with no known secret is not failed by it.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runEnv } from "./env-run.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const CANARY = "fake-canary-3c1f90";

/** runEnv for a stubbed `npm run build` whose output `make(dist)` writes. */
function webBuild(osEnv, make) {
  const root = makeTempDir("env-run-web-");
  const dist = join(root, "dist");
  const said = [];
  const { log, error } = console;
  console.log = console.error = (...a) => said.push(a.join(" "));
  try {
    const code = runEnv({
      argv: ["--root", root, "--web", "--", process.execPath, "run", "build"],
      osEnv: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...osEnv },
      spawnFn: () => {
        make(dist);
        return { status: 0 };
      },
    });
    return { code, text: said.join("\n") };
  } finally {
    Object.assign(console, { log, error });
  }
}
const files = (more) => (dist) => {
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "index.html"), "ok");
  more?.(dist);
};
const KEY = { OPENAI_API_KEY: CANARY };
const link = files((d) => symlinkSync(makeTempDir("env-run-out-"), join(d, "more"), "junction"));

test("a clean build passes; a secret in any kind of file fails, named without its value", () => {
  assert.equal(webBuild(KEY, files()).code, 0);
  const r = webBuild(
    KEY,
    files((d) => writeFileSync(join(d, "level.bin"), `x${CANARY}`)),
  );
  assert.equal(r.code, 1);
  assert.match(r.text, /OPENAI_API_KEY in dist\/level\.bin/);
  assert.ok(!r.text.includes(CANARY));
});

test("what could not be read is a warning with its name, a build with no dist/ included", () => {
  const linked = webBuild(KEY, link);
  assert.equal(linked.code, 0);
  assert.match(linked.text, /WARNING: .*more is a link/);
  const none = webBuild(KEY, () => {});
  assert.equal(none.code, 0);
  assert.match(none.text, /this build wrote no web page or script/);
  assert.doesNotMatch(none.text, /ENOENT/);
});

test("with no known secret nothing starts failing", () => {
  for (const make of [files(), link, () => {}]) assert.equal(webBuild({}, make).code, 0);
});
