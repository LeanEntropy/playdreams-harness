// The one local-package resolver (read side): bin entry, version and installation identity from a
// tree's node_modules, with no spawn and null when the package is not installed.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { binEntry, identityKey, lockIntegrity, resolve } from "./local-pkg.mjs";
import { makeTempDir } from "./test-tmp.mjs";

function tree() {
  const t = makeTempDir("local-pkg-");
  const dir = join(t, "node_modules", "@upstash", "context7-mcp");
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(join(dir, "dist", "index.js"), "");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "@upstash/context7-mcp",
      version: "3.2.3",
      bin: { "context7-mcp": "dist/index.js" },
    }),
  );
  writeFileSync(
    join(t, "package-lock.json"),
    JSON.stringify({
      packages: {
        "node_modules/@upstash/context7-mcp": { version: "3.2.3", integrity: "sha512-abc" },
      },
    }),
  );
  return t;
}

test("resolve: JS entry from bin, version, identity with realpath + lock integrity", () => {
  const t = tree();
  const r = resolve("@upstash/context7-mcp", "context7-mcp", { tree: t });
  assert.equal(r.version, "3.2.3");
  assert.equal(r.entry, join(t, "node_modules", "@upstash", "context7-mcp", "dist", "index.js"));
  assert.equal(r.identity.version, "3.2.3");
  assert.equal(r.identity.integrity, "sha512-abc");
  assert.ok(r.identity.realpath.endsWith(join("dist", "index.js")));
  assert.match(identityKey(r.identity), /\|3\.2\.3\|sha512-abc$/);
  assert.equal(resolve("@upstash/context7-mcp", null, { tree: t }).entry, r.entry, "the only bin");
});

test("resolve: not installed, no tree or a broken package.json is null", () => {
  const t = tree();
  assert.equal(resolve("gopeak", null, { tree: t }), null);
  assert.equal(resolve("gopeak", null, {}), null);
  mkdirSync(join(t, "node_modules", "bad"), { recursive: true });
  writeFileSync(join(t, "node_modules", "bad", "package.json"), "{not json");
  assert.equal(resolve("bad", null, { tree: t }), null);
  assert.equal(lockIntegrity(join(t, "nowhere"), "x"), null);
});

test("binEntry: string bin, named bin, ambiguous bins", () => {
  assert.equal(binEntry({ bin: "cli.js" }), "cli.js");
  assert.equal(binEntry({ bin: { a: "a.js", b: "b.js" } }, "b"), "b.js");
  assert.equal(binEntry({ bin: { a: "a.js", b: "b.js" } }), null);
  assert.equal(binEntry({}), null);
  assert.equal(identityKey(null), "");
});
