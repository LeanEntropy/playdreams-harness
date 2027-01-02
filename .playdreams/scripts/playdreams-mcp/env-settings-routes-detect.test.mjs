// The Keys route's detect body (Keys plan 3.2 / 3.7, stage 6): page key only (403 without it),
// answers candidates in its own response, writes no file and changes no assignment; a save of a
// detected path goes through the ordinary version-checked set and audits source "detected" with
// its label, never the path (env-path-detect.test.mjs checks every emitted label is allowed).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { createEnvSettingsRoutes, ENV_ROUTE } from "./env-settings-routes.mjs";
import { DETECT_SOURCES } from "./env-settings-setup.mjs";

const TOKEN = "t".repeat(64);
const PAGE_KEY = "k".repeat(64);
const CANARY = `pdcanary_${randomBytes(8).toString("hex")}`;
const DETECTED = `/opt/${CANARY}/godot`;

async function harness(env, detect) {
  const home = makeTempDir("env-detect-");
  writeFileSync(join(home, ".env"), env);
  const ctx = { port: 0, token: TOKEN, pageKey: PAGE_KEY };
  const routes = createEnvSettingsRoutes({
    ctx,
    home,
    osEnv: {},
    pathCtx: { platform: process.platform, home: "/no-such-home-dir", osEnv: {} },
    detect,
  });
  const server = createServer(async (req, res) => {
    if (!(await routes.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const origin = `http://127.0.0.1:${ctx.port}`;
  const call = async (body, key = PAGE_KEY) => {
    const r = await fetch(`${origin}${ENV_ROUTE}`, {
      method: body ? "POST" : "GET",
      headers: {
        "x-sprite-studio-token": TOKEN,
        Origin: origin,
        ...(key ? { "x-pd-page-key": key } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    return { status: r.status, text, json: JSON.parse(text) };
  };
  return { home, call, close: () => server.close() };
}

test("detect: page key only, its own body, no write; a detected save audits the label only", async () => {
  const seen = [];
  const detect = async (keys) => {
    seen.push(keys);
    return { GODOT_BIN: [{ path: DETECTED, source: "found in PATH", ok: true }], BLENDER_BIN: [] };
  };
  const h = await harness("BLENDER_BIN=/usr/bin/blender\n", detect);
  try {
    const before = readFileSync(join(h.home, ".env"), "utf8");
    const locked = await h.call({ detect: {} }, null);
    assert.equal(locked.status, 403);
    assert.ok(!locked.text.includes(CANARY));
    const r = await h.call({ detect: { keys: ["GODOT_BIN", "BLENDER_BIN", "OPENAI_API_KEY", 7] } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(seen.at(-1), ["GODOT_BIN", "BLENDER_BIN"], "only path keys, only strings");
    assert.equal(r.json.candidates.GODOT_BIN[0].path, DETECTED);
    assert.ok(!("keys" in r.json), "detect is its own body, never the view");
    assert.equal(readFileSync(join(h.home, ".env"), "utf8"), before, "detect writes nothing");
    const g = await h.call();
    assert.ok(!g.text.includes(CANARY), "the view never carries a candidate");
    const save = await h.call({
      file: "project",
      version: g.json.version.project,
      changes: [
        {
          key: "GODOT_BIN",
          op: "set",
          value: DETECTED,
          source: "detected",
          label: "found in PATH",
        },
      ],
    });
    assert.equal(save.status, 200, save.text);
    const audit = readFileSync(join(h.home, ".playdreams/var/state/env-audit.jsonl"), "utf8");
    assert.match(
      audit,
      /"key":"GODOT_BIN","action":"set","source":"detected","label":"found in PATH"/,
    );
    assert.ok(!audit.includes(CANARY), "the audit row never carries the path");
    const bad = await h.call({
      file: "project",
      version: save.json.version.project,
      changes: [
        { key: "GODOT_BIN", op: "set", value: DETECTED, source: "detected", label: `/x/${CANARY}` },
      ],
    });
    assert.equal(bad.json.code, "BAD_JSON", "a label off the allowlist is refused");
    assert.ok(!bad.text.includes(CANARY));
  } finally {
    h.close();
  }
});

test("the real detector answers through the route on this machine and writes nothing", async () => {
  const h = await harness("");
  try {
    const r = await h.call({ detect: { keys: ["BUNDLETOOL_JAR", "GITLEAKS_BIN"] } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(Object.keys(r.json.candidates).sort(), ["BUNDLETOOL_JAR", "GITLEAKS_BIN"]);
    for (const list of Object.values(r.json.candidates))
      for (const c of list) assert.ok(DETECT_SOURCES.includes(c.source), c.source);
    assert.equal(readFileSync(join(h.home, ".env"), "utf8"), "");
  } finally {
    h.close();
  }
});
