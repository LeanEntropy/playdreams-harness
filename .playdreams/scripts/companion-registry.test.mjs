// .playdreams/scripts/companion-registry.test.mjs

import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  baseDomain,
  cloudflareEnabled,
  deregister,
  lookup,
  publicUrl,
  readRegistry,
  register,
  slugifySubdomain,
} from "./companion-registry.mjs";

test("slugifySubdomain lowercases and dashes non-alnum", () => {
  assert.equal(slugifySubdomain("ExampleGame"), "examplegame");
  assert.equal(slugifySubdomain("Tanks 3D!"), "tanks-3d");
  assert.equal(slugifySubdomain("___"), "companion"); // never empty
});

test("baseDomain + publicUrl resolve from env", () => {
  assert.equal(baseDomain({}), null, "no default zone");
  assert.equal(baseDomain({ COMPANION_CLOUDFLARE_BASE_DOMAIN: "games.example" }), "games.example");
  assert.equal(publicUrl({}), null);
  assert.equal(
    publicUrl({ COMPANION_CLOUDFLARE_PUBLIC_URL: "https://x.example" }),
    "https://x.example",
  );
  assert.equal(
    publicUrl({
      COMPANION_CLOUDFLARE_SUBDOMAIN: "maj",
      COMPANION_CLOUDFLARE_BASE_DOMAIN: "games.example",
    }),
    "https://maj-companion.games.example",
  );
  assert.equal(publicUrl({ COMPANION_CLOUDFLARE_SUBDOMAIN: "maj" }), null, "no zone, no URL");
});

test("register / lookup / deregister round-trip on a temp file", () => {
  const path = join(tmpdir(), `creg-${process.pid}.json`);
  rmSync(path, { force: true });
  register("t1", 4321, { pid: process.pid }, path);
  assert.equal(lookup("t1", path).port, 4321);
  register("t2", 4322, { pid: process.pid }, path);
  assert.equal(Object.keys(readRegistry(path)).length, 2);
  deregister("t1", path);
  assert.equal(lookup("t1", path), null);
  assert.equal(lookup("t2", path).port, 4322);
  rmSync(path, { force: true });
});

test("register prunes entries whose pid is dead", () => {
  const path = join(tmpdir(), `creg-prune-${process.pid}.json`);
  rmSync(path, { force: true });
  register("dead", 4000, { pid: 999999999 }, path); // pid that is not alive
  register("live", 4001, { pid: process.pid }, path); // pruning happens on register
  assert.equal(lookup("dead", path), null);
  assert.equal(lookup("live", path).port, 4001);
  rmSync(path, { force: true });
});

test("cloudflareEnabled parses the COMPANION_CLOUDFLARE_ENABLED switch", () => {
  assert.equal(cloudflareEnabled({}), false);
  assert.equal(cloudflareEnabled({ COMPANION_CLOUDFLARE_ENABLED: "true" }), true);
  assert.equal(cloudflareEnabled({ COMPANION_CLOUDFLARE_ENABLED: "1" }), true);
  assert.equal(cloudflareEnabled({ COMPANION_CLOUDFLARE_ENABLED: "false" }), false);
});
