// domain-route telemetry: enums only, the per-session surfacing line, and the report grouping.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { TELEMETRY_LOG } from "../paths.mjs";
import { appendEvent, KINDS, readEvents } from "../telemetry.mjs";
import { recordRoute, renderRoutes, routeEvent, sessionLines } from "./domain-route.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const tmp = () => makeTempDir("droute-");
const art = { point: "write", domain: "art", owner: "jen", actor: "main" };

test("the event carries the four enums and nothing else", () => {
  assert.ok(KINDS.includes("domain-route"));
  assert.deepEqual(routeEvent(art), art);
  assert.equal(routeEvent({ ...art, path: "art/x.png" }), null, "extra field");
  assert.equal(routeEvent({ ...art, prompt: "hi" }), null, "extra field");
  assert.equal(routeEvent({ ...art, point: "read" }), null);
  assert.equal(routeEvent({ ...art, owner: "bob" }), null);
  assert.equal(routeEvent({ point: "write", domain: "art", owner: "jen" }), null, "missing actor");
  assert.equal(routeEvent(null), null);
});

test("recordRoute writes one telemetry row with exactly the enum fields", () => {
  const root = tmp();
  try {
    const env = { HARNESS_TELEMETRY: "on" };
    const append = (kind, data, o) => appendEvent(kind, data, { ...o, env });
    recordRoute(art, { root, session: "s1", append });
    const rows = readEvents(join(root, TELEMETRY_LOG));
    assert.equal(rows.length, 1);
    // harnessVersion is envelope, like eventId (b84d5852 stamps it on every row).
    const { ts, ctx, eventId, kind, harnessVersion, ...rest } = rows[0];
    assert.equal(kind, "domain-route");
    assert.equal(typeof harnessVersion, "string");
    assert.deepEqual(rest, art);
    assert.equal(recordRoute({ ...art, file: "x" }, { root, session: "s1", append }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("3 art writes in a session -> one line naming 3x and Jen, once; a new session shows it again", () => {
  const root = tmp();
  try {
    const append = () => ({});
    for (let i = 0; i < 3; i++) recordRoute(art, { root, session: "s1", append });
    recordRoute({ ...art, point: "dispatch" }, { root, session: "s1", append }); // not counted
    assert.deepEqual(sessionLines(root, "s1", { commit: false }).length, 1, "peek does not mark");
    const lines = sessionLines(root, "s1", { commit: true });
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^\[domain\] art work was done outside Jen 3× this session/);
    assert.match(lines[0], /\/jen or dispatch jen/);
    recordRoute(art, { root, session: "s1", append });
    assert.deepEqual(sessionLines(root, "s1", { commit: true }), [], "at most once per session");
    recordRoute(art, { root, session: "s2", append });
    const next = sessionLines(root, "s2", { commit: true });
    assert.equal(next.length, 1);
    assert.match(next[0], /1× this session/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("engineering done inline gets its own line; an unreadable state is no line", () => {
  const root = tmp();
  try {
    const eng = { point: "write", domain: "engineering", owner: "engineering", actor: "main" };
    recordRoute(eng, { root, session: "s1", append: () => ({}) });
    const [line] = sessionLines(root, "s1", { commit: true });
    assert.match(line, /engineering work was done in the main session 1×/);
    assert.deepEqual(sessionLines(join(root, "missing"), "s1", { commit: true }), []);
    assert.deepEqual(sessionLines(root, "", { commit: true }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the report groups domain-route by owner x actor x point", () => {
  const ev = (point, owner, actor) => ({ kind: "domain-route", point, domain: "x", owner, actor });
  const out = renderRoutes([
    ev("write", "jen", "main"),
    ev("write", "jen", "main"),
    ev("answer", "civi", "main"),
    ev("dispatch", "dani", "impl"),
    { kind: "mcp", ok: true },
  ]);
  assert.match(out, /owner\s+actor\s+point\s+n/);
  assert.match(out, /jen\s+main\s+write\s+2/);
  assert.match(out, /civi\s+main\s+answer\s+1/);
  assert.match(out, /dani\s+impl\s+dispatch\s+1/);
  assert.match(renderRoutes([]), /no domain-route events/);
});
