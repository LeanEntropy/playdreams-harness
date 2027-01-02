// The disposable build of a game, with a stand-in for Vite: what a build may touch, which settings and
// secrets it gets, and what stops it. Real Vite builds are in web-release.test.mjs.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { ReleaseConfigError } from "./js-release-config.mjs";
import { buildSite } from "./js-release-site.mjs";
import { makeTempDir } from "./test-tmp.mjs";

// Records how it was called, writes into its working folder as a careless plugin would, then does
// what the game's plan.json asks for.
const VITE = `
const fs = require("node:fs");
const args = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync("plan.json", "utf8"));
const had = fs.readdirSync(".");
fs.writeFileSync("main.js", "overwritten by the build");
fs.mkdirSync("dist", { recursive: true });
fs.writeFileSync("dist/index.html", "from the build");
const out = args[args.indexOf("--outDir") + 1];
const seen = { args, cwd: process.cwd(), mode: process.env.NODE_ENV, secret: process.env.OPENAI_API_KEY ?? null, had };
fs.mkdirSync(out, { recursive: true });
for (const [name, text] of Object.entries(plan.files)) fs.writeFileSync(out + "/" + name, text);
fs.writeFileSync(plan.report, JSON.stringify(seen));
if (plan.fail) { console.error(plan.fail); process.exit(1); }
`;

const SETTINGS = `
export const resolveConfig = async () => ({ envPrefix: "VITE_", envDir: process.cwd(), define: {}, env: {} });
export const loadEnv = () => ({});
`;

function game({ plan = {}, pkg = {}, viteAt = "prototypes/g" } = {}) {
  const root = makeTempDir("jssite-");
  const sourceDir = join(root, "prototypes/g");
  const report = join(root, "seen.json");
  const put = (rel, body) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof body === "string" ? body : JSON.stringify(body));
  };
  put("prototypes/g/package.json", { name: "g", ...pkg });
  put("prototypes/g/index.html", "<!doctype html>");
  put("prototypes/g/main.js", "the player's own code");
  put("prototypes/g/dist/index.html", "an older build");
  put("prototypes/g/plan.json", { files: { "index.html": "built" }, report, ...plan });
  if (viteAt) {
    put(`${viteAt}/node_modules/vite/package.json`, {
      bin: { vite: "bin/vite.cjs" },
      exports: { ".": "./index.mjs", "./package.json": "./package.json" },
    });
    put(`${viteAt}/node_modules/vite/bin/vite.cjs`, VITE);
    // The secret guard asks the game's Vite for its settings before the build.
    put(`${viteAt}/node_modules/vite/index.mjs`, SETTINGS);
  }
  const tmp = join(root, "tmp");
  mkdirSync(tmp);
  const build = () => buildSite({ root, sourceDir, tmp, base: "/sub/" });
  return { sourceDir, tmp, build, seen: () => JSON.parse(readFileSync(report, "utf8")) };
}
const refused = (g, message) =>
  assert.throws(g.build, (e) => {
    assert.ok(e instanceof ReleaseConfigError, e.stack);
    assert.match(e.message, message);
    return true;
  });

test("the build works on a copy: the game, its dist and its packages stay as they were", () => {
  const g = game();
  const { site, notes } = g.build();
  assert.equal(site, join(g.tmp, "site"));
  assert.equal(readFileSync(join(site, "index.html"), "utf8"), "built");
  assert.equal(readFileSync(join(g.sourceDir, "main.js"), "utf8"), "the player's own code");
  assert.equal(readFileSync(join(g.sourceDir, "dist/index.html"), "utf8"), "an older build");
  assert.ok(existsSync(join(g.sourceDir, "node_modules/vite/bin/vite.cjs")), "packages intact");
  assert.deepEqual(readdirSync(g.tmp), ["site"], "the copy is gone");
  assert.ok(!g.seen().had.includes("dist"), "an older build is not copied");
  assert.match(notes.join(), /no "typecheck" script/);
});

test("Vite gets the address and no source maps, in production, without the owner's keys", (t) => {
  const before = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "not-a-real-key";
  t.after(() => {
    if (before === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = before;
  });
  const g = game();
  g.build();
  const { args, mode, secret } = g.seen();
  assert.deepEqual(args, [
    "build",
    "--outDir",
    join(g.tmp, "site"),
    "--emptyOutDir",
    "--base",
    "/sub/",
    "--sourcemap",
    "false",
  ]);
  assert.equal(mode, "production");
  assert.equal(secret, null);
});

test("Vite may be installed in a parent folder of the project", () => {
  const g = game({ viteAt: "." });
  assert.ok(existsSync(join(g.build().site, "index.html")));
});

test("a build that would publish the game's code goes on, and the finding names the file", () => {
  const map = { "index.html": "x", "game.js.map": '{"version":3,"sources":[],"mappings":""}' };
  const { site, findings } = game({ plan: { files: map } }).build();
  assert.ok(existsSync(join(site, "index.html")));
  assert.match(findings.join(), /source maps, which publish your code: game\.js\.map/);
});

test("what stops a build is said in the tool's own words", () => {
  refused(game({ viteAt: null }), /Vite is not installed for this game\. Run "npm install"/);
  refused(game({ plan: { fail: "main.js:3 unexpected token" } }), /main\.js:3 unexpected token/);
  refused(game({ plan: { files: { "a.js": "x" } } }), /without producing index\.html/);
  const typecheck = `node -e "console.log('TS2322 in main.ts');process.exit(2)"`;
  const g = game({ pkg: { scripts: { typecheck } } });
  assert.match(g.build().findings.join(), /the typecheck failed: .*TS2322 in main\.ts/);
  assert.ok(g.seen(), "and Vite was started: a type error does not stop a build");
});

test("a folder that is no Vite game is refused", () => {
  const root = makeTempDir("jssite-");
  assert.throws(
    () => buildSite({ root, sourceDir: root, tmp: root, base: "/" }),
    /not a Vite game: it needs a package\.json and an index\.html/,
  );
});
