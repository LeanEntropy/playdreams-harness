// Keys page writes (Keys plan 3.2-3.3, stage 5): op "delete" removes every active line of a name in
// one file (a registered key keeps its # KEY= slot, a custom key loses its lines, a hand-written
// lowercase line can go), a set refuses client-prefixed names in every file, deprecated aliases
// (naming the canonical key), the internal marker and a case variant already active in the file;
// the view carries per-file line counts, the canonical name of an alias and the missing map.
// Fake canaries only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { createEnvSettingsRoutes, ENV_ROUTE } from "./env-settings-routes.mjs";

const TOKEN = "t".repeat(64);
const PAGE_KEY = "k".repeat(64);
const CANARY = `pdcanary_${randomBytes(8).toString("hex")}`;

async function harness(env) {
  const home = makeTempDir("env-delete-");
  writeFileSync(join(home, ".env"), env);
  const ctx = { port: 0, token: TOKEN, pageKey: PAGE_KEY };
  const audit = [];
  const routes = createEnvSettingsRoutes({
    ctx,
    home,
    osEnv: {},
    pathCtx: { platform: process.platform, home: "/no-such-home-dir", osEnv: {} },
    onSaved: async () => {
      audit.push(true);
      return [];
    },
  });
  const server = createServer(async (req, res) => {
    if (!(await routes.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const origin = `http://127.0.0.1:${ctx.port}`;
  const call = async (body) => {
    const r = await fetch(`${origin}${ENV_ROUTE}`, {
      method: body ? "POST" : "GET",
      headers: {
        "x-sprite-studio-token": TOKEN,
        Origin: origin,
        "x-pd-page-key": PAGE_KEY,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    assert.ok(!text.includes(CANARY), "no canary in a response");
    return { status: r.status, json: JSON.parse(text) };
  };
  const one = async (change) => {
    const g = await call();
    return call({ file: "project", version: g.json.version.project, changes: [change] });
  };
  const envText = () => readFileSync(join(home, ".env"), "utf8");
  return { home, call, one, envText, close: () => server.close() };
}

test("delete: every line of the name goes; registered keeps its slot; custom and lowercase go", async () => {
  const h = await harness(
    `# OpenAI\nOPENAI_API_KEY=${CANARY}\nA_B=1\nOPENAI_API_KEY=${CANARY}2\nMINE=${CANARY}\nmine_lower=${CANARY}\n`,
  );
  try {
    const g = await h.call();
    const row = g.json.keys.find((k) => k.key === "OPENAI_API_KEY");
    assert.deepEqual(row.lines, { project: 2, publisher: 0 }, "the view counts lines per file");
    const r = await h.one({ key: "OPENAI_API_KEY", op: "delete" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.applied, ["OPENAI_API_KEY"]);
    assert.match(h.envText(), /^# OpenAI\n# OPENAI_API_KEY=\nA_B=1\n/);
    assert.ok(!h.envText().includes(`${CANARY}2`), "the duplicate went too");
    assert.equal((await h.one({ key: "MINE", op: "delete" })).status, 200);
    assert.equal((await h.one({ key: "mine_lower", op: "delete" })).status, 200);
    assert.equal(h.envText(), "# OpenAI\n# OPENAI_API_KEY=\nA_B=1\n");
    const audit = readFileSync(join(h.home, ".playdreams/var/state/env-audit.jsonl"), "utf8");
    assert.match(audit, /"key":"MINE","action":"delete"/);
    const bad = await h.one({ key: "no-dash", op: "delete" });
    assert.equal(bad.json.code, "BAD_KEY");
  } finally {
    h.close();
  }
});

test("set refuses client prefixes, aliases, the marker and a case variant in the file", async () => {
  const h = await harness("openai_api_key=x\n");
  try {
    const code = async (change) => (await h.one(change)).json;
    const vite = await code({ key: "VITE_THING", op: "set", value: CANARY });
    assert.equal(vite.code, "CLIENT_EXPOSED");
    const alias = await code({ key: "RUNCOMFY_API_KEY", op: "set", value: CANARY });
    assert.equal(alias.code, "DEPRECATED_NAME");
    assert.match(alias.error, /RUNCOMFY_TOKEN/, "the answer names the canonical key");
    const marker = await code({ key: "PLAYDREAMS_PUBLISHER_KEYS", op: "set", value: "A" });
    assert.equal(marker.code, "KEY_NOT_ALLOWED");
    const clash = await code({ key: "OPENAI_API_KEY", op: "set", value: CANARY });
    assert.equal(clash.code, "CASE_CONFLICT");
    assert.match(clash.error, /OPENAI_API_KEY.*openai_api_key/);
    assert.equal(h.envText(), "openai_api_key=x\n", "nothing written");
    assert.equal((await h.one({ key: "VITE_THING", op: "delete" })).status, 200, "delete is fine");
    const g = await h.call();
    const alias2 = g.json.keys.find((k) => k.key === "OPENAI_API_KEY");
    assert.equal(alias2.canonical, "OPENAI_API_KEY");
    assert.equal(typeof g.json.missing, "object", "the view names unset required keys by group");
  } finally {
    h.close();
  }
});
