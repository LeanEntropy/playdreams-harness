import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeCheckouts } from "../playdreams-mcp/studio-testkit.mjs";
import {
  INBOX_INDEX_REL,
  readInboxIndex,
  unreadBanner,
  unreadCount,
} from "./studio-inbox-context.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const SRC = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "studio-inbox-context.mjs"),
  "utf8",
);

function project(index) {
  const root = makeTempDir("pd-inbox-");
  const file = join(root, INBOX_INDEX_REL);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof index === "string" ? index : JSON.stringify(index));
  return root;
}

test("a missing or half-written index prints nothing and never throws", () => {
  assert.equal(unreadBanner(makeTempDir("pd-inbox-")), null);
  for (const bad of [
    '{"claimable": [{"chatId"',
    "",
    "null",
    "[]",
    '{"claimable": 7}',
    '{"claimable": [null, 3]}',
  ]) {
    const root = project(bad);
    assert.equal(unreadBanner(root), null, `index: ${bad}`);
  }
});

test("the module never writes (static scan)", () => {
  assert.doesNotMatch(
    SRC,
    /\b(writeFile|appendFile|mkdir|rename|unlink|rm|copyFile|createWriteStream|open|truncate|chmod|utimes|symlink)(Sync)?\s*\(/,
  );
});

test("one studio: a session rooted in any worktree reads the primary tree's inbox index", () => {
  const { main, wt1, wt2 } = makeCheckouts();
  const file = join(main, INBOX_INDEX_REL);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ claimable: [{ chatId: "c1", targetSession: "S1" }] }));
  for (const root of [main, wt1, wt2]) {
    assert.equal(unreadBanner(root), "studio: 1 unread", root);
  }
  rmSync(wt1, { recursive: true, force: true });
  assert.equal(readInboxIndex(wt1), null, "a vanished worktree reads nothing, no throw");
});

test("studio-inbox-context imports node builtins only", () => {
  const specs = [...SRC.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)].map(
    (m) => m[1],
  );
  assert.ok(specs.length > 0, "the scan sees the imports");
  for (const s of specs)
    assert.ok(
      s.startsWith("node:") && builtinModules.includes(s.slice(5)),
      `non-builtin import: ${s}`,
    );
});

test('session banner shows "studio: N unread" only when N > 0', () => {
  assert.equal(unreadBanner(makeTempDir("pd-inbox-")), null);
  assert.equal(unreadBanner(project({ claimable: [], boundSessions: ["S1"] })), null);
  const root = project({
    claimable: [
      { chatId: "c1", targetSession: "S1" },
      { chatId: "c2", targetSession: "S2" },
      { chatId: "c3" },
    ],
    boundSessions: ["S1", "S2"],
  });
  assert.equal(unreadCount(root), 3);
  assert.equal(unreadBanner(root), "studio: 3 unread");
});
