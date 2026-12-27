import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { entryHash } from "./mcp-entry-hash.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { mergeServers, settleMcp } from "./update-mcp.mjs";

const v = (over = {}) => ({ command: "npx", args: ["a"], env: { KEY: "${KEY}" }, ...over });
const one = (o, t, b, more = {}) =>
  mergeServers({ ours: { s: o }, theirs: { s: t }, base: b && { s: b }, ...more });

test("a change on one side is settled, also when both changed different fields", () => {
  assert.deepEqual(one(v(), v({ args: ["b"] }), v()).servers.s, v({ args: ["b"] }));
  assert.deepEqual(one(v({ timeout: 9 }), v(), v()).servers.s, v({ timeout: 9 }));
  const both = one(v({ env: { KEY: "${KEY}", MINE: "1" } }), v({ args: ["b"] }), v());
  assert.deepEqual(both.servers.s, v({ args: ["b"], env: { KEY: "${KEY}", MINE: "1" } }));
  assert.deepEqual(both.questions, []);
});

test("the same field changed on both sides is a question; the answer decides that field only", () => {
  const args = [v({ args: ["mine"], timeout: 9 }), v({ args: ["new"] }), v()];
  const [q] = one(...args).questions;
  assert.deepEqual([q.name, q.fields], ["s", ["args"]]);
  const mine = one(...args, { choice: () => "mine" });
  assert.deepEqual(mine.servers.s, v({ args: ["mine"], timeout: 9 }));
  assert.deepEqual(mine.questions, []);
  const taken = one(...args, { choice: () => "new" });
  assert.deepEqual(taken.servers.s, v({ args: ["new"], timeout: 9 }));
});

test("without a base an entry of an old release is updated, any other one is a question", () => {
  const t = v({ args: ["new"] });
  assert.equal(one(v({ args: ["own"] }), t, null).questions.length, 1);
  const old = one(v(), t, null, { isReleased: (e) => entryHash(e) === entryHash(v()) });
  assert.deepEqual([old.servers.s, old.questions], [t, []]);
});

test("a server the project took out stays out; a new one comes in", () => {
  const r = mergeServers({ ours: {}, theirs: { s: v(), n: v() }, base: { s: v() } });
  assert.deepEqual([r.removed, Object.keys(r.servers)], [["s"], ["n"]]);
});

const LIB = dirname(fileURLToPath(import.meta.url));
function project(servers, base) {
  const root = makeTempDir("mcp-");
  const put = (rel, value) => {
    fs.mkdirSync(dirname(join(root, rel)), { recursive: true });
    fs.writeFileSync(join(root, rel), typeof value === "string" ? value : JSON.stringify(value));
  };
  put(".playdreams/config.json", { engine: "web" });
  put(".playdreams/engines/web/mcp.json", { mcpServers: {} });
  put(".playdreams/mcp-base.json", { mcpServers: base });
  put(".mcp.json", typeof servers === "string" ? servers : { mcpServers: servers });
  return root;
}
const mcp = (dir) => JSON.parse(fs.readFileSync(join(dir, ".mcp.json"), "utf8")).mcpServers;

test("in a project: own servers stay, and no value of an entry is ever shown", async () => {
  const secret = "made-up-value-123";
  const ours = { tool: v({ env: { KEY: secret } }), own: v({ url: "x" }) };
  const root = project(ours, { tool: v() });
  const dir = project(ours, { tool: v({ env: { KEY: "${OTHER}" } }), fresh: v() });
  const lines = [];
  const items = await settleMcp({ root, dir, lines, answers: new Map() });
  assert.deepEqual([items[0].file, items[0].why], [".mcp.json#tool", "env.KEY"]);
  assert.ok(!JSON.stringify([items, lines]).includes(secret));
  assert.deepEqual(Object.keys(mcp(dir)).sort(), ["fresh", "own", "tool"]);
  const answers = new Map([[items[0].file, { choice: "new", id: items[0].id }]]);
  assert.deepEqual(await settleMcp({ root, dir, lines, answers }), []);
  assert.equal(mcp(dir).tool.env.KEY, "${OTHER}");
  assert.ok(!fs.existsSync(join(dir, ".mcp.json.harness-new")));
});

test("a file with comments is left alone and named", async () => {
  const text = '{ // mine\n "mcpServers": {} }';
  const dir = project(text, { tool: v() });
  const lines = [];
  assert.deepEqual(await settleMcp({ root: dir, dir, lines, answers: new Map() }), []);
  assert.equal(fs.readFileSync(join(dir, ".mcp.json"), "utf8"), text);
  assert.match(lines[0], /not changed/);
});

test("the list of released entries is in the form it is compared with", () => {
  const list = JSON.parse(fs.readFileSync(join(LIB, "released-mcp-entries.json"), "utf8"));
  assert.ok(list.hashes.length > 10 && list.hashes.every((h) => /^[0-9a-f]{16}$/.test(h)));
});
