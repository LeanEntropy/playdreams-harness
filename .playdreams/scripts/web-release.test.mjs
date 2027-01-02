// The web production lane against real copies of both templates: real Vite, no Capacitor anywhere.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ASIDE, confirmSecret } from "./lib/build-secrets.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { listBuilds } from "./lib/js-release-builds.mjs";
import { listSite } from "./lib/js-release-manifest.mjs";
import { spawnEnvForTests } from "./lib/test-tmp.mjs";
import {
  findWebModules,
  makeWebWorkspace,
  NO_WEB_MODULES,
  startWatchedVite,
  until,
} from "./lib/web-lab-testkit.mjs";
import { HARNESS_ROOT } from "./paths.mjs";

const skip = !findWebModules() && NO_WEB_MODULES;
const opts = { skip, timeout: 300_000 };
const CANARY = ["fake", "canary", "webrelease", "91c4"].join("-");

function cli(root, args, env = {}) {
  const r = spawnSync(
    process.execPath,
    [join(HARNESS_ROOT, ".playdreams/scripts/web-release.mjs"), ...args, "--root", root],
    { encoding: "utf8", env: { ...spawnEnvForTests(), ...env }, keepEnv: Object.keys(env) },
  );
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const home = (root) => join(root, "release/my-game");
const builds = (root) => listBuilds(home(root), "web");
const leftovers = (root) =>
  readdirSync(join(home(root), "builds")).filter((n) => n.startsWith(".tmp-"));
const edit = (file, change) => writeFileSync(file, change(readFileSync(file, "utf8")));
const setRelease = (root, change) =>
  edit(join(home(root), "release.json"), (t) => {
    const c = JSON.parse(t);
    change(c);
    return JSON.stringify(c);
  });
const init = (root) => assert.equal(cli(root, ["init", "--id", "my-game"]).code, 0);
const key = { OPENAI_API_KEY: CANARY };

for (const framework of ["phaser", "three"])
  test(
    `${framework}: init, build and verify from a clean prototype, with no Capacitor`,
    opts,
    () => {
      const { root, proto } = makeWebWorkspace(framework);
      const before = listSite(proto, { skip: ["node_modules"] });
      const made = cli(root, ["init", "--id", "my-game", "--name", "My Game"]);
      assert.equal(made.code, 0, made.out);
      assert.deepEqual(readdirSync(home(root)), ["release.json"], "init creates nothing else");

      const built = cli(root, ["build", "--id", "my-game"], key);
      assert.equal(built.code, 0, built.out);
      assert.match(built.out, /scanned (\d+) of \1 files/);
      const [dir] = builds(root);
      assert.ok(built.out.includes(dir), "the folder to upload is printed");
      assert.deepEqual(readdirSync(dir).sort(), ["manifest.json", "site"]);
      const names = listSite(join(dir, "site")).map((f) => f.path);
      assert.ok(names.includes("index.html") && names.includes("sw.js"));
      assert.deepEqual(
        names.filter((n) => n.endsWith(".map")),
        [],
        "no sourcemaps",
      );
      assert.doesNotMatch(readFileSync(join(dir, "site/index.html"), "utf8"), /(src|href)="\//);
      assert.deepEqual(leftovers(root), []);

      const ok = cli(root, ["verify", "--id", "my-game"], key);
      assert.equal(ok.code, 0, ok.out);
      const none = { PLAYWRIGHT_BROWSERS_PATH: join(root, "no-browsers") };
      const blind = cli(root, ["smoke", "--id", "my-game"], none);
      assert.equal(blind.code, 2, "a missing browser is unchecked, never a pass or a broken game");
      assert.match(blind.out, /npx playwright install chromium/);
      assert.doesNotMatch(blind.out, /\u2554/, "without the box Playwright draws");
      writeFileSync(join(dir, "site/added.txt"), "x");
      const bad = cli(root, ["verify", "--id", "my-game"], key);
      assert.equal(bad.code, 1, bad.out);
      assert.match(bad.out, /added\.txt/);

      assert.deepEqual(listSite(proto, { skip: ["node_modules"] }), before, "prototype unchanged");
      assert.ok(existsSync(join(proto, "node_modules/vite/package.json")), "dependencies intact");
      assert.ok(!existsSync(join(root, "node_modules")) && !built.out.includes("apacitor"));
    },
  );

test("a config that writes to ./dist leaves a filled dist/ unchanged", opts, () => {
  const { root, proto } = makeWebWorkspace("phaser");
  mkdirSync(join(proto, "dist/assets"), { recursive: true });
  writeFileSync(join(proto, "dist/index.html"), "staging build");
  writeFileSync(join(proto, "dist/assets/a.js"), "old");
  edit(join(proto, "vite.config.ts"), (t) =>
    t
      .replace(
        'import { defineConfig } from "vite";',
        '$&\nimport { mkdirSync, writeFileSync } from "node:fs";',
      )
      .replace(
        "export default defineConfig({",
        '$&\n  plugins: [{ name: "stray", closeBundle() { mkdirSync("dist", { recursive: true }); writeFileSync("dist/index.html", "HIT"); } }],',
      )
      .replace("build: {", '$&\n    outDir: "./dist",\n    emptyOutDir: true,'),
  );
  const before = listSite(join(proto, "dist"));
  init(root);
  const built = cli(root, ["build", "--id", "my-game"], key);
  assert.equal(built.code, 0, built.out);
  assert.deepEqual(listSite(join(proto, "dist")), before);
});

test("a game's own .map levels are kept and don't stop the build", opts, () => {
  const { root, proto } = makeWebWorkspace("phaser");
  init(root);
  mkdirSync(join(proto, "public/levels"), { recursive: true });
  const level = '{"version":1,"name":"lvl","sections":[{"id":1}]}';
  writeFileSync(join(proto, "public/levels/one.map"), level);
  writeFileSync(join(proto, "public/keys.map"), '{"version":2,"mappings":{"jump":"space"}}');
  const r = cli(root, ["build", "--id", "my-game"], key);
  assert.equal(r.code, 0, r.out);
  const site = JSON.stringify(readdirSync(home(root), { recursive: true }));
  assert.match(site, /one\.map/);
  assert.match(site, /keys\.map/);
});

test(
  "a planted .bin secret stops the build until the user allows it, and again at verify",
  opts,
  () => {
    const { root, proto } = makeWebWorkspace("phaser");
    init(root);
    writeFileSync(join(proto, "public/leak.bin"), `\0\0${CANARY}\0`);
    const r = cli(root, ["build", "--id", "my-game"], key);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /STOPPED: .*\n {2}- OPENAI_API_KEY in public\/leak\.bin/);
    assert.ok(!r.out.includes(CANARY));
    assert.deepEqual([builds(root), leftovers(root)], [[], []]);

    const found = { platform: "web", name: "OPENAI_API_KEY", reason: "test" };
    confirmSecret(root, { ...found, step: "build", file: "public/leak.bin" });
    const allowed = cli(root, ["build", "--id", "my-game"], key);
    assert.equal(allowed.code, 0, allowed.out);
    assert.match(allowed.out, /OPENAI_API_KEY is inside the app .*as you allowed/);
    const refused = cli(root, ["verify", "--id", "my-game"], key);
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /this web upload[\s\S]*--step upload --file "leak\.bin"/);
    confirmSecret(root, { ...found, step: "upload", file: "leak.bin" });
    assert.equal(cli(root, ["verify", "--id", "my-game"], key).code, 0);
    assert.equal(cli(root, ["build", "--id", "my-game"], key).code, 1, "the yes was for one build");
  },
);

test("a secret that only the finished page holds sets that build aside", opts, () => {
  const { root, proto } = makeWebWorkspace("phaser");
  init(root);
  edit(join(proto, "vite.config.ts"), (t) =>
    t
      .replace(
        'import { defineConfig } from "vite";',
        '$&\nimport { writeFileSync } from "node:fs";\nlet out = "";',
      )
      .replace(
        "export default defineConfig({",
        `$&\n  plugins: [{ name: "late", configResolved(c) { out = c.build.outDir; }, closeBundle() { writeFileSync(out + "/late.txt", ["fake", "canary", "webrelease", "91c4"].join("-")); } }],`,
      ),
  );
  const r = cli(root, ["build", "--id", "my-game"], key);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /OPENAI_API_KEY in late\.txt/);
  assert.ok(existsSync(join(home(root), "builds", ASIDE, "site/late.txt")), "kept, and named");
  assert.deepEqual([builds(root), leftovers(root)], [[], []]);
});

test(
  "an inline source map set in the game's own config is a warning, and verify refuses it",
  opts,
  () => {
    const { root, proto } = makeWebWorkspace("three");
    init(root);
    edit(join(proto, "vite.config.ts"), (t) =>
      t.replace("build: {", '$&\n    rollupOptions: { output: { sourcemap: "inline" } },'),
    );
    const r = cli(root, ["build", "--id", "my-game"], key);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /WARNING: .*source map.*assets\/.*\.js/);
    assert.equal(builds(root).length, 1);
    const v = cli(root, ["verify", "--id", "my-game"], key);
    assert.equal(v.code, 1, v.out);
    assert.match(v.out, /built with problems: .*source map/);
  },
);

test(
  "a trailing slash on --source, given now or saved earlier, copies no dependencies",
  opts,
  () => {
    const { root } = makeWebWorkspace("three");
    const made = cli(root, ["init", "--id", "my-game", "--source", "prototypes/my-game/"]);
    assert.equal(made.code, 0, made.out);
    const file = join(home(root), "release.json");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).source, "prototypes/my-game");
    setRelease(root, (c) => (c.source = "./prototypes//my-game/"));
    const r = cli(root, ["build", "--id", "my-game"], key);
    assert.equal(r.code, 0, r.out);
  },
);

test("a folder link inside the game is named in one line", opts, () => {
  const { root, proto } = makeWebWorkspace("three");
  init(root);
  mkdirSync(join(root, "shared"));
  symlinkSync(join(root, "shared"), join(proto, "src/shared"), "junction");
  const r = cli(root, ["build", "--id", "my-game"], key);
  if (r.code === 0) return; // this system can copy the link, so there is nothing to refuse
  assert.match(r.out, /FAIL.*src\/shared is a link/);
  assert.doesNotMatch(r.out, /\n\s+at /, "no stack trace");
  assert.deepEqual([builds(root), leftovers(root)], [[], []]);
});

test("verify refuses a build whose settings are no longer those of release.json", opts, () => {
  const { root } = makeWebWorkspace("three");
  init(root);
  assert.equal(cli(root, ["build", "--id", "my-game"], key).code, 0);
  const saved = readFileSync(join(home(root), "release.json"), "utf8");
  for (const [change, want] of [
    [(c) => (c.version = "1.1.0"), /version is 1\.0\.0 in the build and 1\.1\.0 in release\.json/],
    [(c) => (c.web.base = "/games/x/"), /web\.base is \.\/ in the build and \/games\/x\//],
    [(c) => (c.web.pwa = true), /web\.pwa is false in the build and true/],
  ]) {
    writeFileSync(join(home(root), "release.json"), saved);
    setRelease(root, change);
    const r = cli(root, ["verify", "--id", "my-game"], key);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, want);
    assert.match(r.out, /web-release\.mjs build --id my-game/);
  }
  writeFileSync(join(home(root), "release.json"), saved);
  assert.equal(cli(root, ["verify", "--id", "my-game"], key).code, 0);
});

test("a host's own script is noted, and a missing one is a warning in one line", opts, () => {
  const { root, proto } = makeWebWorkspace("three");
  init(root);
  const page = readFileSync(join(proto, "index.html"), "utf8");
  const add = (src) =>
    writeFileSync(
      join(proto, "index.html"),
      page.replace("</head>", `<script defer src="${src}"></script></head>`),
    );
  add("/_vercel/insights/script.js");
  const ok = cli(root, ["build", "--id", "my-game"], key);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /warning.*\/_vercel\/insights\/script\.js/);
  add("/lib/missing.js");
  const bad = cli(root, ["build", "--id", "my-game"], key);
  assert.equal(bad.code, 0, bad.out);
  assert.match(bad.out, /WARNING: .*missing\.js.*not in the build/);
  assert.doesNotMatch(bad.out, /\n\s+at /, "no stack trace");
});

test("with no known secret value a web build warns and continues", opts, () => {
  const { root } = makeWebWorkspace("phaser");
  init(root);
  const r = cli(root, ["build", "--id", "my-game"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /warning.*not verified/i);
});

test("over budget is a warning, and a broken Android project is not looked at", opts, () => {
  const { root } = makeWebWorkspace("phaser");
  init(root);
  mkdirSync(join(home(root), "mobile/android"), { recursive: true });
  writeFileSync(join(home(root), "mobile/capacitor.config.json"), "{ broken");
  setRelease(root, (c) => (c.budgets.initialJsGzipKB = 5));
  const r = cli(root, ["build", "--id", "my-game"], key);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /WARNING: over budget\. initialJsGzipKB.*assets\/index-/s);
  assert.equal(builds(root).length, 1);
});

test(
  "a type error is a warning; a game Vite cannot build stops with the tool's own message",
  opts,
  () => {
    const { root, proto } = makeWebWorkspace("phaser");
    init(root);
    writeFileSync(join(proto, "src/broken.ts"), "export const n: number = 'text';\n");
    const typed = cli(root, ["build", "--id", "my-game"], key);
    assert.equal(typed.code, 0, typed.out);
    assert.match(typed.out, /WARNING: the typecheck failed: .*broken\.ts.*TS2322/s);
    assert.equal(builds(root).length, 1);
    writeFileSync(join(proto, "src/broken.ts"), "");
    writeFileSync(join(root, "outside.ts"), "export const n = 1;\n");
    writeFileSync(
      join(proto, "src/reach.js"),
      'import { n } from "../../../outside.ts"; console.log(n);\n',
    );
    edit(join(proto, "index.html"), (t) =>
      t.replace("</body>", '<script type="module" src="/src/reach.js"></script></body>'),
    );
    const reach = cli(root, ["build", "--id", "my-game"], key);
    assert.equal(reach.code, 1, reach.out);
    assert.match(reach.out, /outside/);
    assert.deepEqual([builds(root).length, leftovers(root)], [1, []]);
  },
);

test("a real web build is invisible to a dev server that is running", opts, async () => {
  const { root, proto } = makeWebWorkspace("three");
  init(root);
  const dev = await startWatchedVite(proto);
  try {
    const r = cli(root, ["build", "--id", "my-game"], key);
    assert.equal(r.code, 0, r.out);
    const probe = join(proto, "src/watch-probe.ts");
    const seen = await until(() => {
      writeFileSync(probe, `export const at = ${Date.now()};\n`);
      return dev.events.some((e) => e.endsWith("src/watch-probe.ts"));
    });
    assert.ok(seen, "the control edit is seen");
    assert.deepEqual(
      dev.events.filter((e) => !e.endsWith("src/watch-probe.ts")),
      [],
    );
  } finally {
    await dev.close();
  }
});

test(
  "clear refusals: no id, no game, no dependencies, unknown command, nothing to verify",
  opts,
  () => {
    const { root } = makeWebWorkspace("phaser");
    assert.match(cli(root, ["init"]).out, /--id/);
    assert.match(cli(root, ["init", "--id", "nope"]).out, /--source/);
    assert.match(cli(root, ["ship", "--id", "my-game"]).out, /unknown command/i);
    assert.match(cli(root, ["build", "--id", "my-game", "--basee", "/"]).out, /unknown flag/);
    init(root);
    const v = cli(root, ["verify", "--id", "my-game"]);
    assert.equal(v.code, 3, v.out);
    setRelease(root, (c) => (c.source = "bare"));
    mkdirSync(join(root, "bare"));
    writeFileSync(join(root, "bare/package.json"), "{}");
    writeFileSync(join(root, "bare/index.html"), "x");
    assert.match(cli(root, ["build", "--id", "my-game"]).out, /npm install/);
  },
);
