import assert from "node:assert/strict";
import { test } from "node:test";
import { isMcpFragment, mergeUserFile, overlayUserServers, splitUserMcp } from "./mcp-user.mjs";

const j = (v) => `${JSON.stringify(v, null, 2)}\n`;
const A = { type: "stdio", command: "a" };
const B = { type: "http", url: "https://b" };
const MINE = { command: "my-tool" };
const BASE = { mcpServers: { a: A, b: B } };

test("isMcpFragment: mcp-base and engine fragments only", () => {
  assert.equal(isMcpFragment(".playdreams/mcp-base.json"), true);
  assert.equal(isMcpFragment(".playdreams/engines/godot/mcp.json"), true);
  assert.equal(isMcpFragment(".playdreams\\engines\\web\\mcp.json"), true);
  assert.equal(isMcpFragment(".mcp.json"), false);
  assert.equal(isMcpFragment(".playdreams/mcp-user.json"), false);
});

test("splitUserMcp: a whole new server on an unchanged base is a pure user addition", () => {
  const ours = j({ mcpServers: { a: A, b: B, mine: MINE } });
  const theirs = j({ mcpServers: { a: A, b: B, playdreams: { command: "node" } } });
  assert.deepEqual(splitUserMcp({ ours, base: j(BASE), theirs }), { userServers: { mine: MINE } });
});

test("splitUserMcp: an edited harness server, a removed one or a name clash is not", () => {
  const theirs = j(BASE);
  const edited = j({ mcpServers: { a: { ...A, command: "x" }, b: B, mine: MINE } });
  assert.equal(splitUserMcp({ ours: edited, base: j(BASE), theirs }), null);
  const removed = j({ mcpServers: { a: A, mine: MINE } });
  assert.equal(splitUserMcp({ ours: removed, base: j(BASE), theirs }), null);
  const clash = j({ mcpServers: { ...BASE.mcpServers, mine: { command: "upstream" } } });
  assert.equal(
    splitUserMcp({
      ours: j({ mcpServers: { ...BASE.mcpServers, mine: MINE } }),
      base: j(BASE),
      theirs: clash,
    }),
    null,
  );
  const topLevel = j({ ...BASE, note: "mine", mcpServers: { ...BASE.mcpServers, mine: MINE } });
  assert.equal(splitUserMcp({ ours: topLevel, base: j(BASE), theirs }), null);
  assert.equal(splitUserMcp({ ours: "{ not json", base: j(BASE), theirs }), null);
  assert.equal(splitUserMcp({ ours: j(BASE), base: j(BASE), theirs }), null, "nothing added");
});

test("mergeUserFile: creates, merges, and refuses a differing same-name entry", () => {
  assert.equal(mergeUserFile(null, { mine: MINE }), j({ mcpServers: { mine: MINE } }));
  const cur = j({ mcpServers: { old: A } });
  assert.equal(mergeUserFile(cur, { mine: MINE }), j({ mcpServers: { old: A, mine: MINE } }));
  assert.equal(
    mergeUserFile(j({ mcpServers: { mine: MINE } }), { mine: MINE }),
    j({ mcpServers: { mine: MINE } }),
  );
  assert.equal(mergeUserFile(j({ mcpServers: { mine: A } }), { mine: MINE }), null);
});

test("planUserMcpMove without base text: rebuilt base must hash to a known base", async () => {
  const { planUserMcpMove } = await import("./mcp-user.mjs");
  const ours = j({ mcpServers: { a: A, mine: MINE } });
  const theirs = j({ mcpServers: { a: A, p: B } });
  const fsLike = { existsSync: () => false };
  const hash = (t) => `h:${t}`;
  const known = [hash(j({ mcpServers: { a: A } }))];
  assert.deepEqual(
    planUserMcpMove({ fsLike, targetRoot: "x", ours, base: null, theirs, baseHashes: known, hash }),
    { userText: j({ mcpServers: { mine: MINE } }), servers: ["mine"] },
  );
  assert.equal(
    planUserMcpMove({
      fsLike,
      targetRoot: "x",
      ours,
      base: null,
      theirs,
      baseHashes: ["h:other"],
      hash,
    }),
    null,
  );
});

test("overlayUserServers: user last, same name wins", () => {
  assert.deepEqual(overlayUserServers({ mcpServers: { a: A } }, { a: MINE, mine: MINE }), {
    mcpServers: { a: MINE, mine: MINE },
  });
  const c = { mcpServers: { a: A } };
  assert.equal(overlayUserServers(c, {}), c);
});
