// The scan reads the folder the build wrote, wherever the project puts it, and says so when it cannot tell.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { buildDist } from "../web-run-util.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { buildOutput, buildScript, scanBuiltOutput } from "./web-build-output.mjs";

const CANARY = "fake-canary-77aa01";
const KEY = { OPENAI_API_KEY: CANARY };
const RESULT = { env: KEY, scrub: new Set(["OPENAI_API_KEY"]) };

function project(files) {
  const dir = makeTempDir("web-output-");
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  return dir;
}
const pkg = (scripts) => ({ "package.json": JSON.stringify({ scripts }) });
const named = (files, opts) => {
  const dir = project(files);
  return buildOutput(dir, opts).named.map((p) => relative(dir, p).replaceAll("\\", "/"));
};

test("every folder the script and the config name is listed", () => {
  const vite = (text) => ({ ...pkg({ build: "tsc && vite build" }), "vite.config.ts": text });
  assert.deepEqual(named(vite(`export default { build: { outDir: "out" } }`)), ["out"]);
  assert.ok(
    named(vite(`export default { root: "web", build: { outDir: "../out" } }`)).includes("out"),
  );
  assert.deepEqual(named(vite(`export default {\n  // outDir: "old"\n  build: {} }`)), []);
  assert.deepEqual(named(vite(`export default { build: { outDir: join(__dirname, "o") } }`)), [
    "o",
  ]);
  const two = "vite build --outDir=a && vite build --ssr s.ts --outDir 'b'";
  assert.deepEqual(named(pkg({ build: two })), ["a", "b"]);
  const prod = pkg({
    "build:prod": "npm run base -- --minify",
    base: "vite build --outDir release",
  });
  assert.deepEqual(named(prod, { script: "build:prod" }), ["release"]);
  assert.deepEqual(named({}, { script: "", args: ["vite", "build", "--outDir", "x"] }), ["x"]);
});

test("where Vitest looks for tests is not an output folder; every other dir still is", () => {
  const cfg = (text, dep = "vitest") => ({
    "package.json": JSON.stringify({
      scripts: { build: "vite build" },
      devDependencies: { [dep]: "1" },
    }),
    "vite.config.ts": text,
  });
  const only = (text) => named(cfg(`export default { ${text} }`));
  assert.deepEqual(only(`test: { dir: "." }`), []);
  assert.deepEqual(only(`test: { include: ["**/*.{test,spec}.ts"], dir: ".." }`), []);
  assert.deepEqual(only(`test: { dir: "." }, build: { outDir: "out" }`), ["out"]);
  const globs = `test: { include: ["**/*.a.ts"] }, build: { outDir: "out" }, x: ["**/*.b.ts"]`;
  assert.deepEqual(only(globs), ["out"], "a glob does not start a comment");
  // Kept as output folders, since these could be one.
  const rollup = `build: { rollupOptions: { output: { dir: "web" } } }`;
  assert.deepEqual(only(`test: { dir: "t" }, ${rollup}`), ["web"]);
  assert.deepEqual(only(`test: { x: { dir: "t" } }`), ["t"]);
  assert.deepEqual(only(`plugins: [copy({ dir: "t" })]`), ["t"]);
  assert.deepEqual(only(`build: { outDir: c.test.dir }, test: { dir: "t" }`), ["t"]);
  assert.deepEqual(
    only(`build: { rollupOptions: { output: { dir: c.test.dir } } }, test: { dir: "t" }`),
    ["t"],
  );
  assert.deepEqual(named(cfg(`export default { test: { dir: "t" } }`, "other")), ["t"]);
});

test("build:prod and friends count as a build", () => {
  assert.equal(buildScript("npm", ["run", "build:prod"]), "build:prod");
  assert.equal(buildScript("C:\\n\\npm.cmd", ["run", "build"]), "build");
  assert.equal(buildScript("npx", ["vite", "build"]), "");
  assert.equal(buildScript("npm", ["run", "dev"]), null);
});

const build = (files, make, env = KEY) => {
  const dir = project(files);
  const run = () => {
    make(dir);
    return { ok: true, exitCode: 0, output: "built" };
  };
  const warnings = [];
  const r = buildDist(dir, {
    root: dir,
    warn: (text) => warnings.push(text),
    guard: () => ({ ok: true, result: { env, scrub: new Set(["OPENAI_API_KEY"]) } }),
    run,
  });
  return { ...r, warnings: warnings.join("\n") };
};
const write = (f, text) => (dir) => {
  mkdirSync(dirname(join(dir, f)), { recursive: true });
  writeFileSync(join(dir, f), text);
};

test("a secret in the real folder is found while an older dist/ lies beside it", () => {
  const files = {
    "dist/index.html": "old",
    "vite.config.js": `export default { build: { outDir: "build" } }`,
  };
  const r = build(files, write("build/index.js", CANARY));
  assert.equal(r.ok, false);
  assert.match(r.output, /OPENAI_API_KEY in build\/index\.js/);
  assert.ok(!r.output.includes(CANARY));
});

const LEAKS = [
  ["tsc, then vite", "tsc --outDir types && vite build", "", ["types/a.js"], "dist/x.js"],
  ["two builds", "vite build --outDir a && vite build --outDir b", "", ["a/a.js"], "b/x.js"],
  ["a plugin's outDir", "vite build", 'dts({ outDir: "types" })', ["types/a.d.ts"], "dist/x.js"],
  [
    "client and server",
    "vite build --outDir dist/client && vite build --ssr s.ts --outDir dist/server",
    "",
    ["dist/client/a.js"],
    "dist/server/x.js",
  ],
  ["a copy made afterwards", "vite build && node copy.mjs", "", ["dist/a.js"], "public_html/x.js"],
  ["rollup's dir", "vite build", 'output: { dir: "site" }', ["dist/a.js"], "site/x.js"],
  ["a computed outDir", "vite build", "outDir: x ? 'a' : 'b'", [], "b/x.js"],
  ["another package", "turbo run build", "", [], "apps/web/dist/x.js"],
  ["a folder outside", "vite build --outDir ../site-out", "", [], "../site-out/x.js"],
];

test("a secret is found in whichever folder the build wrote it", () => {
  for (const [name, script, config, clean, leak] of LEAKS) {
    const r = build({ ...pkg({ build: script }), "vite.config.ts": config }, (dir) => {
      for (const f of clean) write(f, "ok")(dir);
      write(leak, CANARY)(dir);
    });
    assert.equal(r.ok, false, name);
    assert.match(r.output, /OPENAI_API_KEY in \S*x\.js/, name);
  }
});

const OLD = new Date(Date.now() - 3_600_000);
/** A file whose content keeps an old date, as copyFileSync leaves it on Windows. */
const copied = (f, text) => (dir) => {
  write(f, text)(dir);
  utimesSync(join(dir, f), OLD, OLD);
};

test("dist/ and the folders named are read whole, whatever the dates in them", () => {
  const stamp = write("src/version.js", "1");
  for (const [script, leak] of [
    ["node stamp.mjs && node copy.mjs", "dist/app.js"],
    ["vite build --outDir site", "site/cfg.js"],
    ["vite build --outDir site", "dist/old.js"],
    ["node copy.mjs", "www/cfg.js"],
  ]) {
    const r = build(pkg({ build: script }), (dir) => {
      stamp(dir);
      copied(leak, CANARY)(dir);
    });
    assert.equal(r.ok, false, leak);
    assert.match(r.output, /OPENAI_API_KEY in \S*\.js/, leak);
  }
});

test("an older dist/ beside a build that names another folder is read, and said to be older", () => {
  const files = { ...pkg({ build: "vite build --outDir site" }), "dist/a.js": CANARY };
  const dir = project(files);
  const later = Date.now() + 60_000;
  write("site/index.html", "ok")(dir);
  utimesSync(join(dir, "site/index.html"), new Date(later), new Date(later));
  const r = scanBuiltOutput(dir, { result: RESULT, since: later });
  assert.equal(r.ok, false);
  assert.match(
    r.line,
    /^dist\/ \(nothing new in it: it may be left over from an earlier build\): /,
  );
  write("dist/a.js", "ok")(dir);
  const clean = scanBuiltOutput(dir, { result: RESULT, since: later });
  assert.equal(clean.ok, true, clean.line);
  assert.match(clean.line, /site\/: .*dist\/ \(nothing new/);
});

test("a build into the project folder itself has its older files read too", () => {
  const dir = project({ ...pkg({ build: "vite build --outDir ." }), "old.js": CANARY });
  const r = scanBuiltOutput(dir, { result: RESULT, since: Date.now() + 60_000 });
  assert.equal(r.ok, false);
  assert.match(r.line, /^\.\/: .*OPENAI_API_KEY in old\.js/);
});

test("what was not read is a warning that names it: a link in an output folder, whichever way it was found", () => {
  const link = (f) => (dir) => {
    write("dist/index.html", "ok")(dir);
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    symlinkSync(makeTempDir("web-output-link-"), join(dir, f), "junction");
  };
  for (const [script, f] of [
    ["vite build", "dist/more"],
    ["vite build --outDir site", "site/more"],
    ["vite build && node copy.mjs", "www/more"],
  ]) {
    const r = build(pkg({ build: script }), link(f));
    assert.equal(r.ok, true, f);
    assert.match(r.warnings, /more is a link/, f);
    const quiet = build(pkg({ build: script }), link(f), {});
    assert.equal(quiet.ok, true, f);
    assert.match(quiet.output, /more is a link/, f);
  }
});

test("a build that wrote no web page goes on, and a warning says what to do", () => {
  const dir = project({ ...pkg({ build: "vite build" }), "dist/index.html": "old" });
  const later = Date.now() + 60_000; // so everything in the project is older than the build
  const stale = scanBuiltOutput(dir, { result: RESULT, since: later });
  assert.equal(stale.ok, false);
  assert.match(stale.line, /this build wrote no web page or script\. Set build\.outDir/);
  const types = build(pkg({ build: "tsc --noEmit" }), () => {});
  assert.equal(types.ok, true);
  assert.match(types.warnings, /only checks types.*npm run typecheck/);
  const cached = build(pkg({ build: "turbo run build" }), () => {});
  assert.match(cached.warnings, /web app's own folder.*turbo run build --force/);
  const icons = project(pkg({ "build:icons": "node icons.mjs" }));
  const said = scanBuiltOutput(icons, { result: RESULT, since: later, script: "build:icons" }).line;
  assert.match(said, /`build:icons` makes the web page.*icons or data.*`npm run make:icons`/);
  assert.doesNotMatch(said, /types|turbo|vite/i);
  assert.doesNotMatch(types.warnings, /ENOENT/);
  const away = 'const o = "../" + name; export default { build: { outDir: o } }';
  const lost = build(
    { ...pkg({ build: "vite build" }), "vite.config.ts": away },
    write("a.js", "ok"),
  );
  assert.match(lost.warnings, /computed and may lie outside the project/);
});

test("a package's own .env, saved just before the build, is not output; one in dist/ is", () => {
  const own = build({ ...pkg({ build: "vite build" }), ".env": CANARY }, write("dist/a.js", "ok"));
  assert.equal(own.ok, true, own.output);
  assert.equal(build(pkg({ build: "vite build" }), write("dist/.env", CANARY)).ok, false);
});

test("with no known secret the build stands, and the line says what was not checked", () => {
  const r = build({}, () => {}, {});
  assert.equal(r.ok, true);
  assert.match(r.output, /secrets not verified: this build wrote no web page/);
});
