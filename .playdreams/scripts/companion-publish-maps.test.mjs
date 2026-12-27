// No source map leaves this computer in a Companion publish. No network: the uploader is a fake.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { writePage } from "./companion-page.mjs";
import { collectPublishFiles, publishSite } from "./companion-publish.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// An older playtest copy with maps, and a Godot export beside it. The uploader is a fake.
function sharedSite(js) {
  const root = makeTempDir("companion-pub-maps-");
  const dir = join(root, ".playdreams", "var", "companion");
  const rel = ".playdreams/var/web/companion-builds/demo";
  mkdirSync(join(root, rel), { recursive: true });
  mkdirSync(join(root, ".export", "web"), { recursive: true });
  writeFileSync(join(root, rel, "index.html"), "<p>x</p>");
  writeFileSync(join(root, rel, "app.js"), js);
  writeFileSync(join(root, rel, "app.js.map"), '{"version":3,"mappings":""}');
  for (const f of ["index.html", "index.js", "index.wasm", "index.pck"])
    writeFileSync(join(root, ".export", "web", f), "GODOT");
  writePage({ slug: "p", title: "P", blocks: [{ type: "play", src: `${rel}/index.html` }] }, dir);
  const sent = [];
  const run = (_cmd, args) => {
    sent.push(args.join(" "));
    return { status: 0, stdout: "", stderr: "" };
  };
  return { root, sent, publish: () => publishSite({ root, subdomain: "s", env: {}, run }) };
}

test("publishSite: an older playtest copy goes up without its maps, and a Godot export goes up whole", () => {
  const { sent, publish } = sharedSite("run()\n//# sourceMappingURL=app.js.map");
  assert.equal(publish().ok, true);
  assert.equal(sent.filter((s) => /\.map\b/.test(s)).length, 0);
  assert.equal(sent.filter((s) => /companion-builds\/demo/.test(s)).length, 2);
  assert.equal(sent.filter((s) => /s\/\.export\/web\//.test(s)).length, 4);
});

test("publishSite: a map inside an older copy uploads nothing and says which file", () => {
  const { sent, publish } = sharedSite("//# sourceMappingURL=data:application/json;base64,e30K");
  const r = publish();
  assert.equal(r.ok, false);
  assert.match(r.failed[0].message, /app\.js contains a source map/);
  assert.deepEqual(sent, []);
});

test("each file left out is named once, and a game's own level still goes up", () => {
  const { root } = sharedSite("run()");
  const level = join(root, ".export", "web", "one.map");
  writeFileSync(level, '{"version":1,"name":"lvl","sections":[{"id":1}]}');
  const said = [];
  const files = collectPublishFiles(root, undefined, (l) => said.push(l));
  assert.ok(files.includes(level));
  assert.equal(said.length, 1);
  assert.match(said[0], /companion-builds\/demo\/app\.js\.map left out: a source map/);
});

test("a play block that points straight at a prototype's build is checked for an inline map", () => {
  const { root, sent, publish } = sharedSite("run()");
  const rel = "prototypes/a/dist/index.html";
  mkdirSync(join(root, "prototypes/a/dist"), { recursive: true });
  const map = "//# sourceMappingURL=data:application/json;base64,e30K";
  writeFileSync(join(root, rel), `<script>x\n${map}\n</script>`);
  const dir = join(root, ".playdreams", "var", "companion");
  writePage({ slug: "q", title: "Q", blocks: [{ type: "play", src: rel }] }, dir);
  const r = publish();
  assert.equal(r.ok, false);
  assert.match(r.failed[0].message, /index\.html contains a source map/);
  assert.deepEqual(sent, []);
});
