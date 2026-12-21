// `mcp-resolve.mjs --auto` (a post-update step): adopt the recomposed .mcp.json sidecar with no
// manual step when the resolve preserves NOTHING of the user's ("N from the update + 0 preserved").
// Real user content (a server only the active file has) keeps the manual review path.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { runResolve } from "./mcp-resolve.mjs";

const ROOT = "/proj";
const ACTIVE = join(ROOT, ".mcp.json");
const SIDECAR = join(ROOT, ".mcp.json.harness-new");
const OLD = { mcpServers: { context7: { command: "npx", args: ["-y", "context7"] } } };
const NEW = {
  mcpServers: {
    context7: { command: "node", args: ["context7.mjs"] },
    playdreams: { command: "node", args: ["server.mjs"] },
  },
};

function fakeFs(files) {
  const store = new Map(Object.entries(files));
  return {
    writes: [],
    removed: [],
    existsSync: (p) => store.has(p),
    readFileSync: (p) => {
      if (!store.has(p)) throw new Error(`ENOENT ${p}`);
      return store.get(p);
    },
    readdirSync: (p) => {
      throw new Error(`ENOENT ${p}`);
    },
    writeFileSync(p, data) {
      store.set(p, data);
      this.writes.push({ path: p, data });
    },
    rmSync(p) {
      store.delete(p);
      this.removed.push(p);
    },
  };
}
function capture() {
  const chunks = [];
  return { out: { write: (s) => chunks.push(s) }, text: () => chunks.join("") };
}

test("--auto adopts the sidecar when nothing of the user's would be preserved", () => {
  const fs = fakeFs({ [ACTIVE]: JSON.stringify(OLD), [SIDECAR]: JSON.stringify(NEW) });
  const cap = capture();
  const r = runResolve({ root: ROOT, argv: ["--auto"], out: cap.out, fsLike: fs });
  assert.equal(r.applied, true);
  assert.deepEqual(JSON.parse(fs.writes[0].data).mcpServers, NEW.mcpServers);
  assert.deepEqual(fs.removed, [SIDECAR]);
  assert.match(cap.text(), /adopted .mcp.json.harness-new automatically/);
  assert.match(cap.text(), /2 from the update \+ 0 preserved/);
});

test("--auto leaves real user content for review: nothing written, the manual command named", () => {
  const mine = { ...OLD, mcpServers: { ...OLD.mcpServers, "my-user-tool": { command: "x" } } };
  const fs = fakeFs({ [ACTIVE]: JSON.stringify(mine), [SIDECAR]: JSON.stringify(NEW) });
  const cap = capture();
  const r = runResolve({ root: ROOT, argv: ["--auto"], out: cap.out, fsLike: fs });
  assert.equal(r.applied, false);
  assert.equal(fs.writes.length, 0);
  assert.equal(fs.removed.length, 0);
  assert.match(cap.text(), /my-user-tool/);
  assert.match(cap.text(), /node \.playdreams\/scripts\/mcp-resolve\.mjs/);
});

test("--auto with no sidecar is a silent no-op", () => {
  const fs = fakeFs({ [ACTIVE]: JSON.stringify(OLD) });
  const cap = capture();
  const r = runResolve({ root: ROOT, argv: ["--auto"], out: cap.out, fsLike: fs });
  assert.equal(r.noop, true);
  assert.equal(cap.text(), "");
});
