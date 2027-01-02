import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { renderSessionBody, validateSession } from "./companion-sessions.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  buildDirFor,
  buildPlaytestSession,
  defaultQuestions,
  publishBuildAssets,
  publishPlaytest,
  rewriteRootAssetPaths,
  toProjectRelative,
  writeSessionFile,
} from "./web-playtest-publish.mjs";

test("rewriteRootAssetPaths: root-absolute src/href become relative; other schemes untouched", () => {
  const html = `<script type="module" crossorigin src="/assets/index-abc.js"></script>
<link rel="stylesheet" crossorigin href="/assets/index-abc.css">
<img src="//cdn.example.com/a.png">
<a href="https://example.com/x">x</a>`;
  const out = rewriteRootAssetPaths(html);
  assert.match(out, /src="\.\/assets\/index-abc\.js"/);
  assert.match(out, /href="\.\/assets\/index-abc\.css"/);
  assert.match(out, /src="\/\/cdn\.example\.com\/a\.png"/, "protocol-relative untouched");
  assert.match(out, /href="https:\/\/example\.com\/x"/, "absolute URL untouched");
});

test("defaultQuestions: three design-doc defaults (2 text + 1 choice)", () => {
  const qs = defaultQuestions();
  assert.equal(qs.length, 3);
  assert.equal(qs.filter((q) => q.kind === "text").length, 2);
  assert.equal(qs.filter((q) => q.kind === "choice").length, 1);
});

test("buildPlaytestSession: playtest mode, play block, defaults to the standard questions/group", () => {
  const s = buildPlaytestSession({
    id: "demo-playtest",
    prototypeId: "demo",
    playSrc: ".playdreams/var/web/companion-builds/demo/index.html",
  });
  assert.equal(s.mode, "playtest");
  assert.equal(s.play.src, ".playdreams/var/web/companion-builds/demo/index.html");
  assert.equal(s.group, "demo");
  assert.deepEqual(s.questions, defaultQuestions());
  assert.equal(validateSession(s).length, 0, "produced session must pass the density guard clean");
});

test("buildPlaytestSession: custom questions/caption/dimensions/agent override the defaults", () => {
  const s = buildPlaytestSession({
    id: "x",
    prototypeId: "demo",
    playSrc: "a/index.html",
    playCaption: "try it",
    width: 480,
    height: 854,
    agent: "jen",
    changeSummary: "new HUD",
    questions: [{ id: "q1", q: "Does movement feel responsive?", kind: "text" }],
  });
  assert.equal(s.agent, "jen");
  assert.equal(s.play.width, 480);
  assert.equal(s.play.height, 854);
  assert.deepEqual(s.context, ["new HUD"]);
  assert.equal(s.questions.length, 1);
  assert.equal(validateSession(s).length, 0);
});

test("renderSessionBody renders the produced session's play iframe + question refs", () => {
  const s = buildPlaytestSession({
    id: "demo-playtest",
    prototypeId: "demo",
    playSrc: ".playdreams/var/web/companion-builds/demo/index.html",
    questions: [{ id: "q1", q: "Does movement feel responsive?", kind: "text" }],
  });
  const html = renderSessionBody(s, { replies: [] });
  assert.match(html, /play-frame/);
  assert.match(html, /data-ref="q1"/);
  assert.match(html, /Does movement feel responsive/);
});

test("publishBuildAssets: throws without a dist/; copies + rewrites once built", () => {
  const root = makeTempDir("wpp-root-");
  const protoDir = makeTempDir("wpp-proto-");
  try {
    assert.throws(() => publishBuildAssets(protoDir, "demo", root), /build the prototype first/);

    const distDir = join(protoDir, "dist");
    mkdirSync(join(distDir, "assets"), { recursive: true });
    writeFileSync(join(distDir, "assets", "app.js"), "console.log(1)");
    writeFileSync(
      join(distDir, "index.html"),
      '<script type="module" crossorigin src="/assets/app.js"></script>',
    );

    const { destDir, indexPath } = publishBuildAssets(protoDir, "demo", root);
    assert.equal(destDir, buildDirFor("demo", root));
    assert.ok(existsSync(join(destDir, "assets", "app.js")), "asset file copied");
    const html = readFileSync(indexPath, "utf8");
    assert.match(html, /src="\.\/assets\/app\.js"/);

    // republishing overwrites stale content rather than accumulating it
    writeFileSync(join(distDir, "index.html"), '<script src="/assets/app.js"></script><!--v2-->');
    publishBuildAssets(protoDir, "demo", root);
    assert.match(readFileSync(indexPath, "utf8"), /v2/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(protoDir, { recursive: true, force: true });
  }
});

test("publishBuildAssets: the tester copy has no source maps, and dist/ keeps its own", () => {
  const root = makeTempDir("wpp-maps-root-");
  const protoDir = makeTempDir("wpp-maps-proto-");
  const assets = join(protoDir, "dist", "assets");
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(protoDir, "dist", "index.html"), '<script src="/assets/app.js"></script>');
  writeFileSync(join(assets, "app.js"), "run()\n//# sourceMappingURL=app.js.map\n");
  writeFileSync(
    join(assets, "app.js.map"),
    '{"version":3,"mappings":"","sourcesContent":["mine"]}',
  );
  writeFileSync(join(assets, "level.map"), "a level of the game");
  const { destDir } = publishBuildAssets(protoDir, "demo", root);
  assert.deepEqual(readdirSync(join(destDir, "assets")).sort(), ["app.js", "level.map"]);
  assert.equal(readFileSync(join(destDir, "assets", "app.js"), "utf8"), "run()\n");
  assert.ok(existsSync(join(assets, "app.js.map")));
  assert.match(readFileSync(join(assets, "app.js"), "utf8"), /sourceMappingURL=app\.js\.map/);
});

test("publishPlaytest: a map inside a file stops the publish, names the file and keeps the last copy", () => {
  const root = makeTempDir("wpp-inline-root-");
  const protoDir = makeTempDir("wpp-inline-proto-");
  const dist = join(protoDir, "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "index.html"), "<p>good</p>");
  const opts = { prototypeId: "demo", prototypeDir: protoDir, root, build: false };
  publishPlaytest(opts);
  writeFileSync(
    join(dist, "app.js"),
    "run()\n//# sourceMappingURL=data:application/json;base64,e30K",
  );
  assert.throws(() => publishPlaytest(opts), /app\.js contains a source map.*build\.sourcemap/s);
  assert.deepEqual(readdirSync(buildDirFor("demo", root)), ["index.html"]);
});

test("toProjectRelative: forward-slash, project-relative", () => {
  const root = join("C:", "proj");
  const abs = join(root, ".playdreams", "var", "web", "companion-builds", "demo", "index.html");
  assert.equal(
    toProjectRelative(root, abs),
    ".playdreams/var/web/companion-builds/demo/index.html",
  );
});

test("writeSessionFile writes JSON under <root>/.playdreams/var/companion/sessions/", () => {
  const root = makeTempDir("wpp-session-");
  try {
    const s = buildPlaytestSession({
      id: "demo-playtest",
      prototypeId: "demo",
      playSrc: "a/index.html",
    });
    const p = writeSessionFile(root, s);
    assert.ok(
      p.endsWith(join(".playdreams", "var", "companion", "sessions", "demo-playtest.session.json")),
    );
    assert.deepEqual(JSON.parse(readFileSync(p, "utf8")), s);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("publishPlaytest: end-to-end with an injected runBuild (never shells out in tests)", () => {
  const root = makeTempDir("wpp-e2e-root-");
  const protoDir = makeTempDir("wpp-e2e-proto-");
  try {
    mkdirSync(join(protoDir, "dist", "assets"), { recursive: true });
    writeFileSync(join(protoDir, "dist", "assets", "app.js"), "1");
    writeFileSync(join(protoDir, "dist", "index.html"), '<script src="/assets/app.js"></script>');

    let built = false;
    const result = publishPlaytest({
      prototypeId: "demo",
      prototypeDir: protoDir,
      root,
      runBuild: () => {
        built = true;
        return { ok: true };
      },
      questions: [{ id: "q1", q: "Does movement feel responsive?", kind: "text" }],
    });
    assert.equal(built, true);
    assert.equal(result.playSrc, ".playdreams/var/web/companion-builds/demo/index.html");
    assert.ok(existsSync(result.sessionPath));

    // build:false must not call runBuild, and must reuse the existing dist/
    built = false;
    publishPlaytest({
      prototypeId: "demo",
      prototypeDir: protoDir,
      root,
      build: false,
      runBuild: () => {
        built = true;
        return { ok: true };
      },
    });
    assert.equal(built, false);

    // a failing build surfaces its output in the thrown error
    assert.throws(
      () =>
        publishPlaytest({
          prototypeId: "demo",
          prototypeDir: protoDir,
          root,
          runBuild: () => ({ ok: false, exitCode: 1, output: "tsc error" }),
        }),
      /tsc error/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(protoDir, { recursive: true, force: true });
  }
});
