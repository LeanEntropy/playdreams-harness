// The plugin-route HTTP shape (project-tabs-http.mjs) and the renamed-field hint: an old or wrong
// filter name is a clear 400 / validation message, never the misleading 403 "Preview unavailable".
import assert from "node:assert/strict";
import { test } from "node:test";
import { validateArgs } from "./playdreams-mcp/action-schema.mjs";
import { projectActions, projectRoutes } from "./project-tabs.mjs";
import { serveProjectRoute } from "./project-tabs-http.mjs";

function fakeRes() {
  const res = { status: 0, body: "" };
  res.writeHead = (status) => {
    res.status = status;
    return res;
  };
  res.setHeader = () => {};
  res.end = (body) => {
    res.body = String(body ?? "");
  };
  return res;
}

async function serve(leaf, reply) {
  projectRoutes.set(`GET plugin/test/${leaf}`, async () => reply);
  const url = new URL(`http://127.0.0.1/api/art-studio/plugin/test/${leaf}`);
  const res = fakeRes();
  const ok = await serveProjectRoute(
    {},
    res,
    {},
    { method: "GET", rest: `plugin/test/${leaf}`, rawPath: url.pathname, url },
  );
  projectRoutes.delete(`GET plugin/test/${leaf}`);
  return { ok, status: res.status, body: res.body ? JSON.parse(res.body) : null };
}

test("a plugin's 4xx reply is served as that client error, with only code, message and a text as detail", async () => {
  const r = await serve("bad", {
    ok: false,
    status: 400,
    code: "UNKNOWN_FILTER",
    error: "unknown filter 'approved' — use designSignedOff",
    extra: "dropped",
  });
  assert.equal(r.ok, true);
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, {
    ok: false,
    code: "UNKNOWN_FILTER",
    error: "unknown filter 'approved' — use designSignedOff",
  });
  const old = { ok: false, status: 409, code: "OLD", error: "Ask Claude to update it." };
  const { body } = await serve("old", { ...old, detail: "node install" });
  assert.deepEqual(body, { ok: false, code: old.code, error: old.error, detail: "node install" });
  assert.equal("detail" in (await serve("odd", { ...old, detail: { a: 1 } })).body, false);
});

test("a falsy reply is still the 403, and a 5xx-looking reply is not passed through", async () => {
  assert.equal((await serve("none", null)).status, 403);
  assert.equal(
    (await serve("five", { ok: false, status: 500, code: "X", error: "x" })).status,
    200,
  );
});

test("char_list names designSignedOff for the old approved filter; other unknown fields get no hint", () => {
  const list = projectActions.find((a) => a.name === "char_list");
  assert.ok(list, "char_list is registered");
  assert.deepEqual(validateArgs(list.schema, { approved: "true" }), [
    "args.approved: unknown field — use designSignedOff",
  ]);
  assert.deepEqual(validateArgs(list.schema, { bogus: "1" }), ["args.bogus: unknown field"]);
  assert.deepEqual(validateArgs(list.schema, { designSignedOff: "true" }), []);
  assert.doesNotMatch(
    JSON.stringify(list.schema),
    /"approved"/,
    "the hint never reaches the published schema",
  );
});
