// classifyGdkFailure: one test per row of the failure table, the old-server (non-JSON) case, and the
// doctrine check that _game-design-knowledge.md reproduces every kind and action.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { classifyGdkFailure } from "./gdk-failure.mjs";
import { fixLine } from "./pd-key-reasons.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DOCTRINE = join(HERE, "..", "..", "agent-extensions", "_game-design-knowledge.md");
const typed = (body) => ({
  toolsPresent: true,
  result: { content: [{ type: "text", text: JSON.stringify(body) }], isError: true },
});
const text = (t) => ({
  toolsPresent: true,
  result: { content: [{ type: "text", text: t }], isError: true },
});
const internal = (err, thing = "this step") =>
  `[MCP] unavailable: pd-game-design-knowledge (${err}). Proceeding with internal knowledge for ${thing}.`;

test("tools absent with a key reason -> key, ask first, the pd-key fix line", () => {
  for (const reason of [
    "missing",
    "rotated",
    "revoked",
    "suspended",
    "untrusted-folder",
    "unknown",
  ]) {
    const v = classifyGdkFailure({ toolsPresent: false, status: { reason } });
    assert.equal(v.kind, "key", reason);
    assert.equal(v.action, "ask-before-continuing");
    assert.equal(v.retry, 0);
    assert.equal(v.fix, fixLine(reason));
    assert.equal(
      v.line,
      `[MCP] unavailable: pd-game-design-knowledge (${reason}). Fix: ${fixLine(reason)}`,
    );
  }
});

test("tools absent with no status asks for the status check first", () => {
  const v = classifyGdkFailure({ toolsPresent: false });
  assert.equal(v.kind, "key");
  assert.equal(v.action, "ask-before-continuing");
  assert.equal(
    v.line,
    "[MCP] unavailable: pd-game-design-knowledge (key not checked). Fix: Run: node .playdreams/scripts/pd-key.mjs status --json",
  );
});

test("tools absent with a good key -> reconnect", () => {
  const v = classifyGdkFailure({ toolsPresent: false, status: { reason: "ok" } });
  assert.equal(v.kind, "reconnect");
  assert.equal(v.action, "ask-before-continuing");
  assert.equal(v.retry, 0);
  assert.equal(v.fix, fixLine("untrusted-folder"));
  assert.equal(
    v.line,
    `[MCP] unavailable: pd-game-design-knowledge (tools not loaded). Fix: ${v.fix}`,
  );
});

test("scope_forbidden -> scope, the grant fix for pd-gdk", () => {
  const v = classifyGdkFailure(typed({ error: "scope_forbidden" }));
  assert.equal(v.kind, "scope");
  assert.equal(v.action, "ask-before-continuing");
  assert.equal(v.retry, 0);
  assert.equal(v.fix, fixLine("scope-forbidden", { service: "pd-gdk" }));
  assert.match(v.fix, /grant pd-gdk/);
  assert.equal(
    v.line,
    `[MCP] unavailable: pd-game-design-knowledge (scope_forbidden). Fix: ${v.fix}`,
  );
});

test("rate_limited within 60 s -> wait and retry once", () => {
  for (const sec of [5, 60]) {
    const v = classifyGdkFailure(typed({ error: "rate_limited", retryAfterSec: sec }));
    assert.equal(v.kind, "rate");
    assert.equal(v.action, "wait-and-retry");
    assert.equal(v.retry, 1);
    assert.equal(v.waitSec, sec);
    assert.equal(v.line, `[MCP] pd-game-design-knowledge rate limited. Retrying once in ${sec} s.`);
  }
});

test("long rate limit, content_unavailable, HTTP 5xx, unreachable -> transient", () => {
  const cases = [
    [typed({ error: "rate_limited", retryAfterSec: 120 }), "rate_limited"],
    [typed({ error: "rate_limited" }), "rate_limited"],
    [typed({ error: "content_unavailable", retryAfterSec: 30 }), "content_unavailable"],
    [{ toolsPresent: true, httpStatus: 500 }, "http-500"],
    [{ toolsPresent: true, httpStatus: 503 }, "http-503"],
    [{ toolsPresent: false, status: { reason: "unreachable" } }, "unreachable"],
  ];
  for (const [input, err] of cases) {
    const v = classifyGdkFailure(input);
    assert.equal(v.kind, "transient", err);
    assert.equal(v.action, "retry-once-then-internal");
    assert.equal(v.retry, 1);
    assert.equal(v.waitSec, undefined);
    assert.equal(v.line, internal(err));
  }
  const named = classifyGdkFailure({
    ...typed({ error: "content_unavailable" }),
    thing: "genre lookup",
  });
  assert.equal(named.line, internal("content_unavailable", "genre lookup"));
});

test("quota_exhausted -> quota, ask first", () => {
  const v = classifyGdkFailure(typed({ error: "quota_exhausted" }));
  assert.equal(v.kind, "quota");
  assert.equal(v.action, "ask-before-continuing");
  assert.equal(v.retry, 0);
  assert.equal(v.fix, fixLine("quota-exhausted"));
  assert.equal(v.line, "[MCP] unavailable: pd-game-design-knowledge (daily quota reached).");
});

test("not-found texts -> search, then a valid id", () => {
  for (const t of [
    "Genre not found: casual/x",
    "Missing required parameter: genre_id",
    "Unknown tool: x",
  ]) {
    const v = classifyGdkFailure(text(t));
    assert.equal(v.kind, "not-found", t);
    assert.equal(v.action, "search-then-valid-id");
    assert.equal(v.retry, 0);
    assert.equal(
      v.line,
      `[MCP] pd-game-design-knowledge: ${t}. Run search_genres, then call with a returned genre_id.`,
    );
  }
});

test("any other isError -> unknown-error, retry once then internal", () => {
  for (const input of [text("boom"), typed({ error: "teapot" }), typed({ message: "x" })]) {
    const v = classifyGdkFailure(input);
    assert.equal(v.kind, "unknown-error");
    assert.equal(v.action, "retry-once-then-internal");
    assert.equal(v.retry, 1);
    assert.equal(v.line, internal("tool error"));
  }
});

test("no error -> ok, continue", () => {
  for (const input of [
    { toolsPresent: true, result: { content: [{ type: "text", text: "{}" }] } },
    { toolsPresent: true, result: { content: [], isError: false } },
    { toolsPresent: true },
  ]) {
    assert.deepEqual(classifyGdkFailure(input), {
      kind: "ok",
      action: "continue",
      retry: 0,
      line: "",
    });
  }
});

test("a non-JSON error text never throws", () => {
  assert.equal(classifyGdkFailure(text("Genre not found: x")).kind, "not-found");
  assert.equal(classifyGdkFailure(text("boom")).kind, "unknown-error");
  for (const result of [
    { isError: true },
    { isError: true, content: null },
    { isError: true, content: [{ type: "image" }] },
    { isError: true, content: [{ type: "text", text: "{not json" }] },
    { isError: true, content: [{ type: "text", text: "null" }] },
  ])
    assert.equal(classifyGdkFailure({ toolsPresent: true, result }).kind, "unknown-error");
  assert.doesNotThrow(() => classifyGdkFailure());
  assert.doesNotThrow(() => classifyGdkFailure({}));
});

test("the doctrine reproduces the failure table", () => {
  const doc = readFileSync(DOCTRINE, "utf8");
  const kinds = [
    "key",
    "reconnect",
    "scope",
    "rate",
    "transient",
    "quota",
    "not-found",
    "unknown-error",
    "ok",
  ];
  const actions = [
    "ask-before-continuing",
    "wait-and-retry",
    "retry-once-then-internal",
    "search-then-valid-id",
    "continue",
  ];
  for (const v of [...kinds, ...actions])
    assert.ok(doc.includes(`\`${v}\``), `doctrine names \`${v}\``);
});
