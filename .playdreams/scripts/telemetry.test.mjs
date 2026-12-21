import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { eventFromHookInput, parseMcpToolName, responseOk } from "../hooks/log-mcp.mjs";
import { anonymize } from "./lib/telemetry-anonymize.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HARNESS_ROOT, SCOPE_STATE, TELEMETRY_LOG } from "./paths.mjs";
import {
  ADOPTION_METRICS,
  adoptionData,
  appendEvent,
  codeFor,
  KINDS,
  loadFlags,
  MANDATORY_KINDS,
  makeEvent,
  REASON_CODES,
  readContext,
} from "./telemetry.mjs";

const NOWHERE =
  process.platform === "win32"
    ? "C:\\projects\\pd-nowhere-studio-7f3a\\.env.publisher"
    : "/srv/pd-nowhere-studio-7f3a/.env.publisher";

const NOW = () => "2026-06-22T00:00:00.000Z";

// In-memory fs double (mirrors the appendInsight test pattern).
function memFs(seed = {}) {
  const files = { ...seed };
  return {
    files,
    existsSync: (p) => p in files,
    readFileSync: (p) => files[p],
    mkdirSync: () => {},
    appendFileSync: (p, data) => {
      files[p] = (files[p] ?? "") + data;
    },
    writeFileSync: (p, data) => {
      files[p] = data;
    },
  };
}
const written = (fs) => {
  const k = Object.keys(fs.files).find((p) => p.endsWith("telemetry.jsonl"));
  return k
    ? fs.files[k]
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
    : [];
};

// ── makeEvent ──
test("makeEvent stamps ts + kind + ctx and spreads data", () => {
  const e = makeEvent(
    "mcp",
    { server: "asset-bank", tool: "search_assets", ok: true },
    {
      ctx: { engine: "godot", genre: "match-3", lane: "production", stage: "implementation" },
      now: NOW,
    },
  );
  assert.equal(e.kind, "mcp");
  assert.equal(e.ts, NOW());
  assert.equal(e.ctx.engine, "godot");
  assert.equal(e.server, "asset-bank");
  assert.equal(e.ok, true);
});

test("makeEvent rejects an unknown kind", () => {
  assert.throws(() => makeEvent("bogus", {}), /unknown telemetry kind/);
  assert.ok(KINDS.includes("agent") && MANDATORY_KINDS.has("mcp"));
});

test("growth is a known telemetry kind", () => {
  assert.ok(KINDS.includes("growth"));
  assert.equal(makeEvent("growth", { verdict: "marginal" }).kind, "growth");
});

test("dani reason codes are recognized; unknown coerces to other", () => {
  assert.ok(REASON_CODES.dani.includes("hook-weak"));
  assert.equal(codeFor("dani", "over-limit"), "over-limit");
  assert.equal(codeFor("dani", "nonsense"), "other");
});

test("jen accepts the composition reason code", () => {
  assert.ok(REASON_CODES.jen.includes("composition"));
  assert.equal(codeFor("jen", "composition"), "composition");
});

// ── adoption metrics ──
test("adoption is a known kind and every metric declares judges/unit/needs", () => {
  assert.ok(KINDS.includes("adoption"));
  for (const [id, def] of Object.entries(ADOPTION_METRICS)) {
    assert.ok(def.judges, `${id} names the plan item(s) it judges`);
    assert.ok(def.unit, `${id} declares a unit`);
    assert.ok(def.needs, `${id} names the missing emitter`);
  }
});

test("adoptionData validates metric, phase and value; defaults phase to post", () => {
  const d = adoptionData({ metric: "capture-flake-rate", value: "0.18", item: "1.2", n: "40" });
  assert.deepEqual(d, {
    metric: "capture-flake-rate",
    value: 0.18,
    phase: "post",
    item: "1.2",
    n: 40,
  });
  assert.throws(() => adoptionData({ metric: "made-up", value: 1 }), /unknown adoption metric/);
  assert.throws(
    () => adoptionData({ metric: "bake-usage", value: 1, phase: "later" }),
    /--phase must be one of/,
  );
  assert.throws(() => adoptionData({ metric: "bake-usage", value: "n/a" }), /finite number/);
  assert.throws(() => adoptionData({ metric: "bake-usage", value: 1, n: "0" }), /sample size/);
});

test("an adoption event round-trips through appendEvent", () => {
  const fs = memFs();
  const e = appendEvent("adoption", adoptionData({ metric: "bake-usage", value: 3 }), {
    fsLike: fs,
    root: "/p",
    env: {},
    now: NOW,
  });
  assert.equal(e.kind, "adoption");
  assert.equal(written(fs)[0].metric, "bake-usage");
});

// ── appendEvent gating ──
test("mandatory mcp writes even with collection OFF", () => {
  const fs = memFs();
  const e = appendEvent(
    "mcp",
    { server: "x", tool: "y", ok: true },
    { fsLike: fs, root: "/p", env: { HARNESS_TELEMETRY_COLLECTION: "false" }, now: NOW },
  );
  assert.ok(e, "returns the written entry");
  assert.equal(written(fs).length, 1);
  assert.equal(written(fs)[0].kind, "mcp");
});

test("toggle-able kind is SUPPRESSED with collection OFF", () => {
  const fs = memFs();
  const e = appendEvent(
    "art-iter",
    { assetKey: "tile", attempt: 2 },
    { fsLike: fs, root: "/p", env: { HARNESS_TELEMETRY_COLLECTION: "false" }, now: NOW },
  );
  assert.equal(e, null, "returns null when suppressed");
  assert.equal(written(fs).length, 0, "nothing written");
});

test("HARNESS_TELEMETRY=none writes nothing, the mandatory mcp floor included", () => {
  const fs = memFs();
  const env = { HARNESS_TELEMETRY: "none" };
  assert.equal(
    appendEvent("mcp", { server: "x" }, { fsLike: fs, root: "/p", env, now: NOW }),
    null,
  );
  assert.equal(
    appendEvent("gate", { gate: "B_gdd" }, { fsLike: fs, root: "/p", env, now: NOW }),
    null,
  );
  assert.equal(written(fs).length, 0);
});

test("the one switch HARNESS_TELEMETRY=off stops collection AND upload; mcp still writes", () => {
  const fs = memFs();
  const env = { HARNESS_TELEMETRY: "off" };
  assert.equal(
    appendEvent("gate", { gate: "B_gdd" }, { fsLike: fs, root: "/p", env, now: NOW }),
    null,
  );
  assert.ok(appendEvent("mcp", { server: "x" }, { fsLike: fs, root: "/p", env, now: NOW }));
  const root = makeTempDir("tel-switch-");
  const off = loadFlags(root, { HARNESS_TELEMETRY: "off" });
  assert.equal(off.collection, false);
  assert.equal(off.autosend, false);
  // an old env file with AUTOSEND=false is treated as off and reported as deprecated
  writeFileSync(join(root, ".env"), "HARNESS_TELEMETRY_AUTOSEND=false\n");
  const old = loadFlags(root, {});
  assert.equal(old.on, false);
  assert.deepEqual(old.deprecated, ["HARNESS_TELEMETRY_AUTOSEND"]);
});

test("toggle-able kind WRITES with collection ON (default)", () => {
  const fs = memFs();
  const e = appendEvent(
    "gate",
    { gate: "B_gdd", status: "approved", decidedAt: NOW() },
    { fsLike: fs, root: "/p", env: {}, now: NOW },
  );
  assert.ok(e);
  assert.equal(written(fs)[0].gate, "B_gdd");
});

// ── readContext dimension stamping ──
test("readContext lifts engine/genre/lane/stage off scope-state.json", () => {
  const root = "/proj";
  const state = {
    engine: { engine: "godot" },
    lane: "production",
    stage: "implementation",
    designIntent: { genre: "mid-core/strategy" },
  };
  const fs = memFs({ [join(root, SCOPE_STATE)]: JSON.stringify(state) });
  const ctx = readContext(root, fs);
  assert.deepEqual(ctx, {
    engine: "godot",
    genre: "mid-core/strategy",
    lane: "production",
    stage: "implementation",
  });
});

test("readContext is empty-but-safe when no scope-state exists", () => {
  const ctx = readContext("/nope", memFs());
  assert.deepEqual(ctx, { engine: "", genre: "", lane: "", stage: "" });
});

test("appendEvent auto-stamps ctx from scope-state when not passed", () => {
  const root = "/proj";
  const fs = memFs({
    [join(root, SCOPE_STATE)]: JSON.stringify({
      engine: { engine: "unity" },
      lane: "prototype",
      stage: "gdd",
    }),
  });
  appendEvent("mcp", { server: "s", tool: "t", ok: true }, { fsLike: fs, root, env: {}, now: NOW });
  assert.equal(written(fs)[0].ctx.engine, "unity");
  assert.equal(written(fs)[0].ctx.lane, "prototype");
});

// ── log-mcp hook parsing ──
test("parseMcpToolName splits server/tool on the __ separator", () => {
  assert.deepEqual(parseMcpToolName("mcp__game_design_knowledge__search_genres"), {
    server: "game_design_knowledge",
    tool: "search_genres",
  });
  assert.equal(parseMcpToolName("Task"), null);
  assert.equal(parseMcpToolName("mcp__only"), null);
});

test("responseOk flags errors and empty content", () => {
  assert.deepEqual(responseOk({ isError: true }), { ok: false, empty: false });
  assert.deepEqual(responseOk({ error: "boom" }), { ok: false, empty: false });
  assert.deepEqual(responseOk({ content: [] }), { ok: true, empty: true });
  assert.deepEqual(responseOk({ content: [{ type: "text", text: "hello" }] }), {
    ok: true,
    empty: false,
  });
});

test("eventFromHookInput builds the mcp event payload", () => {
  const data = eventFromHookInput({
    tool_name: "mcp__asset_bank__search_assets",
    tool_response: { content: [{ text: "" }] },
    session_id: "s-7",
  });
  assert.deepEqual(data, {
    server: "asset_bank",
    tool: "search_assets",
    class: "game",
    ok: true,
    session: "s-7",
    roleRev: "none",
    empty: true,
  });
  assert.equal(eventFromHookInput({ tool_name: "Read" }), null);
});

test("appendEvent's default root is the harness install, never cwd", () => {
  // Its hottest callers are hooks (log-mcp, log-dispatch, logHookGateEvent) which pass no root.
  // With the old "." default those writes — mkdirSync(recursive) included — landed in whatever
  // directory the triggering tool call was in, scattering `.playdreams/var/tracking/` trees.
  const fs = memFs({});
  appendEvent("mcp", { server: "s", tool: "t", ok: true }, { fsLike: fs, env: {}, now: NOW });
  const paths = Object.keys(fs.files);
  assert.ok(
    paths.every((p) => isAbsolute(p)),
    `default-root writes must be absolute, got ${JSON.stringify(paths)}`,
  );
  assert.deepEqual(paths, [join(HARNESS_ROOT, TELEMETRY_LOG)]);
});

// ── test isolation ──
// The flip side of the default above: that same default made the HOOK TEST SUITE append
// to this repo's production log (96% of local hook-gate rows were fixture paths). The
// guard refuses a REAL-fs append into the harness's OWN install while Node's test runner
// is what is running. It is an off switch, not a redirect — no destination is nameable.
test("under the test runner, a real-fs write to the harness's own root is refused", () => {
  const real = join(HARNESS_ROOT, TELEMETRY_LOG);
  const before = existsSync(real) ? statSync(real).size : 0;
  const e = appendEvent("hookgate", { gate: "template-scan", action: "block", file: "fixture.gd" });
  assert.equal(e, null, "returns null, exactly like a suppressed kind");
  assert.equal(existsSync(real) ? statSync(real).size : 0, before, "the real log must not grow");
});

test("the guard is a real-root guard, not a blanket mute — an explicit root still writes", () => {
  const root = makeTempDir("ph-telemetry-unit-");
  try {
    const e = appendEvent("hookgate", { gate: "engine", action: "block" }, { root, now: NOW });
    assert.ok(e, "a test that DIRECTS telemetry at its own fixture still gets events");
    const line = JSON.parse(readFileSync(join(root, TELEMETRY_LOG), "utf8").trim());
    assert.equal(line.gate, "engine");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the mandatory mcp floor is not a way around the guard", () => {
  const real = join(HARNESS_ROOT, TELEMETRY_LOG);
  const before = existsSync(real) ? statSync(real).size : 0;
  assert.equal(appendEvent("mcp", { server: "s", tool: "t", ok: true }), null);
  assert.equal(existsSync(real) ? statSync(real).size : 0, before);
});

test("loadFlags never throws: a broken publisher file keeps collection local and turns upload OFF", async () => {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { makeTempDir } = await import("./lib/test-tmp.mjs");
  const root = makeTempDir("tel-flags-");
  writeFileSync(join(root, ".env"), `PUBLISHER_ENV_FILE=${NOWHERE}\n`);
  const f = loadFlags(root, {});
  assert.equal(f.collection, true);
  assert.equal(f.autosend, false);
});

test("pd-gdk tool names parse", () => {
  assert.deepEqual(parseMcpToolName("mcp__pd-gdk__search_genres"), {
    server: "pd-gdk",
    tool: "search_genres",
  });
  assert.equal(parseMcpToolName("mcp__pd_gdk__search_genres")?.server, "pd_gdk");
});

// Agent base/role-layer plan Task 6.4 (U9): every attribution field on an `agent` event is optional.
test("an agent event with the revision fields and one in the 1.114.3 shape both write and sync", () => {
  const root = makeTempDir("pd-tel-rev-");
  const rev = {
    roleRev: "aaaaaaaaaaa1",
    baseRev: "bbbbbbbbbbb1",
    depsRev: "ccccccccccc1",
    localRev: "ddddddddddd1",
    revSource: "deliverable",
    ref: "gdd@0123456789ab",
  };
  const base = {
    agent: "civi",
    mode: "dispatch",
    deliverable: "gdd",
    outcome: "accepted",
    attempt: 3,
  };
  const env = { HARNESS_TELEMETRY: "on" };
  const fresh = appendEvent("agent", { ...base, reasonCode: "", ...rev }, { root, env });
  const old = appendEvent("agent", { ...base, attempt: 1, reasonCode: "" }, { root, env });
  for (const [k, v] of Object.entries(rev)) assert.equal(fresh[k], v, k);
  assert.equal(old.roleRev, undefined);
  // The anonymizer keeps every new field and cuts a path-shaped ref to its basename.
  const sent = anonymize(fresh);
  for (const [k, v] of Object.entries(rev)) assert.equal(sent[k], v, `${k} survives anonymize`);
  assert.equal(
    anonymize({ ...fresh, ref: "C:\\games\\cozy\\docs\\GDD.md@0123456789ab" }).ref,
    "GDD.md@0123456789ab",
  );
  assert.equal(anonymize({ ...fresh, ref: "/home/me/game/docs/GDD.md" }).ref, "GDD.md");
  assert.deepEqual(anonymize(old), old, "an old-shape row passes through unchanged");
  rmSync(root, { recursive: true, force: true });
});

// Phase 2.1: every appended row names the release that produced it; a caller's value is kept.
test("appendEvent stamps the harness version on every row", () => {
  const fs = memFs({
    [join("/p", ".playdreams", "harness-version.json")]: '{"version":"1.193.9"}',
  });
  const e = appendEvent("gate", { gate: "B_gdd" }, { fsLike: fs, root: "/p", env: {}, now: NOW });
  assert.equal(e.harnessVersion, "1.193.9");
  assert.equal(written(fs)[0].harnessVersion, "1.193.9");
  const kept = appendEvent(
    "mcp",
    { server: "x", harnessVersion: "1.0.0" },
    { fsLike: fs, root: "/p", env: {}, now: NOW },
  );
  assert.equal(kept.harnessVersion, "1.0.0");
  const blank = appendEvent(
    "mcp",
    { server: "x" },
    { fsLike: memFs(), root: "/q", env: {}, now: NOW },
  );
  assert.equal(blank.harnessVersion, "", "no version source: blank, never guessed");
});
