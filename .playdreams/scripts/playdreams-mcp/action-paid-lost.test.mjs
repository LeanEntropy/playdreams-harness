// A paid call whose host vanished may have been charged: it is never run a second time by itself.
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { test } from "node:test";
import { toolsFor } from "./action-registry.mjs";
import { createLinkClient } from "./link-client.mjs";

const entry = (over) => ({
  ...{ name: "art_x", kind: "domain", scope: "write", description: "x", handler: () => {} },
  ...{ schema: { type: "object", properties: {} }, ...over },
});
const run = async (over, err) => {
  let local = 0;
  const [tool] = toolsFor({
    actions: [entry(over)],
    forward: () => Promise.reject(Object.assign(new Error("gone"), err)),
    local: async () => ({ ran: ++local }),
  });
  return { answer: await tool.handler({}), local: () => local };
};

test("the host stopped answering a paid call: no second run, and the session is told", async () => {
  for (const code of ["UNREACHABLE", "ABORTED"]) {
    const r = await run({ paid: true }, { code, sent: true });
    assert.equal(r.local(), 0, code);
    assert.equal(r.answer.isError, true);
    assert.match(r.answer.content[0].text, /may have been charged.*NOT sent again.*pd_status/s);
  }
});

test("a paid call that never left, and a free one, still run without the host", async () => {
  assert.equal((await run({ paid: true }, { code: "NO_HOST" })).local(), 1);
  assert.equal((await run({ paid: true }, { code: "UNREACHABLE", sent: false })).local(), 1);
  assert.equal((await run({ paid: false }, { code: "UNREACHABLE", sent: true })).local(), 1);
});

test("the link knows a refused connection from one that broke after the request was sent", async (t) => {
  const server = net.createServer((s) => {
    s.on("error", () => {});
    s.once("data", () => s.destroy());
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const { port } = server.address();
  const link = createLinkClient({ port, token: "t", generation: "g", link: { linkId: "lnk_a" } });
  const sent = await link.action("art_x", {}).catch((e) => [e.code, e.sent]);
  assert.deepEqual(sent, ["UNREACHABLE", true]);
  await new Promise((r) => server.close(r));
  const refused = await link.action("art_x", {}).catch((e) => [e.code, e.sent]);
  assert.deepEqual(refused, ["UNREACHABLE", false]);
});

test("a success whose answer breaks off counts as sent: warned, and nothing runs again", async (t) => {
  const server = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "application/json", "content-length": 5000 });
    res.write('{"result":{');
    setTimeout(() => res.destroy(), 50);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const { port } = server.address();
  const link = createLinkClient({ port, token: "t", generation: "g", link: { linkId: "lnk_a" } });
  const err = await link.action("art_x", {}).catch((e) => e);
  assert.deepEqual([err.code, err.sent, err.status], ["BAD_ANSWER", true, 200]);
  const paid = await run({ paid: true }, err);
  assert.match(paid.answer.content[0].text, /may have been charged.*NOT sent again/s);
  const free = await run({ paid: false }, err);
  assert.equal(free.answer.isError, true);
  assert.deepEqual([paid.local(), free.local()], [0, 0]);
});
