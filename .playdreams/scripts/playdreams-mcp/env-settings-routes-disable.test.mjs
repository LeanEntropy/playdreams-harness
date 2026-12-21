// Keys page disable / enable (owner request 2026-12-08): op "disable" puts every active line of a
// name behind `# disabled: ` (the resolver treats it as unset), op "enable" takes it off again, the
// pair round-trips byte for byte, an enable next to an active line is refused (KEY_ACTIVE, file
// untouched), the view counts disabled lines, and the display body masks a disabled value like an
// active one. Fake canaries only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { parseEnvText } from "../lib/env-layers.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { createEnvSettingsRoutes, ENV_ROUTE } from "./env-settings-routes.mjs";

const TOKEN = "t".repeat(64);
const PAGE_KEY = "k".repeat(64);
const CANARY = `pdcanary_${randomBytes(8).toString("hex")}`;
const FILE = ".env";

async function harness(text) {
  const home = makeTempDir("env-disable-");
  writeFileSync(join(home, FILE), text);
  const ctx = { port: 0, token: TOKEN, pageKey: PAGE_KEY };
  const routes = createEnvSettingsRoutes({
    ctx,
    home,
    osEnv: {},
    pathCtx: { platform: process.platform, home: "/no-such-home-dir", osEnv: {} },
    onSaved: async () => [],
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
    const t = await r.text();
    assert.ok(!t.includes(CANARY), "no full value in any response");
    return { status: r.status, json: JSON.parse(t) };
  };
  const one = async (change) => {
    const g = await call();
    return call({ file: "project", version: g.json.version.project, changes: [change] });
  };
  const read = () => readFileSync(join(home, FILE), "utf8");
  return { call, one, read, close: () => server.close() };
}

test("disable then enable: unset while disabled, value byte-identical after", async () => {
  const src = `# OpenAI\r\n  OPENAI_API_KEY="${CANARY}"\r\nGODOT_BIN=C:/g.exe\r\n`;
  const h = await harness(src);
  try {
    const r = await h.one({ key: "OPENAI_API_KEY", op: "disable" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(
      h.read(),
      `# OpenAI\r\n  # disabled: OPENAI_API_KEY="${CANARY}"\r\nGODOT_BIN=C:/g.exe\r\n`,
    );
    assert.equal(parseEnvText(h.read()).OPENAI_API_KEY, undefined, "the resolver skips it");
    const row = r.json.keys.find((k) => k.key === "OPENAI_API_KEY");
    assert.deepEqual([row.active, row.disabled.project, row.lines.project], [null, 1, 0]);
    const d = await h.call({ display: true });
    assert.equal(d.json.display.disabled.project.OPENAI_API_KEY, `********${CANARY.slice(-4)}`);
    assert.equal(d.json.display.project.OPENAI_API_KEY, undefined);
    const e = await h.one({ key: "OPENAI_API_KEY", op: "enable" });
    assert.equal(e.status, 200, JSON.stringify(e.json));
    assert.equal(h.read(), src, "round trip is byte-identical");
  } finally {
    h.close();
  }
});

test("a disabled duplicate plus an active line: enable is refused, disable and delete take both", async () => {
  const src = `# disabled: MINE=old${CANARY}\nMINE=new${CANARY}\n`;
  const h = await harness(src);
  try {
    const e = await h.one({ key: "MINE", op: "enable" });
    assert.equal(e.status, 409);
    assert.equal(e.json.code, "KEY_ACTIVE");
    assert.equal(h.read(), src, "nothing written");
    assert.equal((await h.one({ key: "MINE", op: "disable" })).status, 200);
    assert.equal(h.read(), `# disabled: MINE=old${CANARY}\n# disabled: MINE=new${CANARY}\n`);
    const g = await h.call();
    assert.equal(g.json.keys.find((k) => k.key === "MINE").disabled.project, 2);
    assert.equal((await h.one({ key: "MINE", op: "delete" })).status, 200);
    assert.equal(h.read(), "", "a custom key's disabled lines go with it");
  } finally {
    h.close();
  }
});

test("a template placeholder is not a disabled key; an unknown op is refused", async () => {
  const h = await harness("# GODOT_BIN=C:/example.exe\n");
  try {
    const g = await h.call();
    assert.equal(g.json.keys.find((k) => k.key === "GODOT_BIN").disabled.project, 0);
    const r = await h.one({ key: "GODOT_BIN", op: "enable" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.applied, [], "nothing disabled to enable");
    assert.equal((await h.one({ key: "GODOT_BIN", op: "toggle" })).status, 400);
  } finally {
    h.close();
  }
});
