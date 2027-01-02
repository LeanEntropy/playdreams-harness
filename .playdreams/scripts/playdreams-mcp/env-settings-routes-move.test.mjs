// Keys plan 3.2-3.4, stage 9: rename (custom keys and deprecated aliases, in place, one locked
// commit) and move (copy into the other file, then delete from the source, both locks in a fixed
// order). Collisions are refused (DEST_EXISTS, TARGET_HAS_KEY, CASE_CONFLICT), nothing is
// overwritten, a half-done move answers COPIED_NOT_REMOVED with no retry, and no response, error or
// audit row carries a value. Fake canaries only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import nodeFs, { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { applyEdits } from "../lib/env-file-edit.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { createEnvSettingsRoutes, ENV_ROUTE } from "./env-settings-routes.mjs";

const TOKEN = "t".repeat(64);
const PAGE_KEY = "k".repeat(64);
const CANARY = `pdcanary_${randomBytes(8).toString("hex")}`;

async function harness(env, pubText = null, fs = nodeFs) {
  const home = makeTempDir("env-move-");
  let pub = null;
  if (pubText !== null) {
    const dir = join(makeTempDir("env-move-pub-"), "studio");
    mkdirSync(dir, { recursive: true });
    pub = join(dir, ".env.publisher");
    writeFileSync(pub, pubText, { mode: 0o600 });
    env = `PUBLISHER_ENV_FILE=${pub}\n${env}`;
  }
  writeFileSync(join(home, ".env"), env);
  const ctx = { port: 0, token: TOKEN, pageKey: PAGE_KEY };
  const routes = createEnvSettingsRoutes({
    ctx,
    home,
    fs,
    osEnv: {},
    pathCtx: { platform: process.platform, home: "/no-such-home-dir", osEnv: {} },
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
  const versions = async () => (await call()).json.version;
  const read = (p) => readFileSync(p, "utf8");
  const auditText = () => {
    try {
      return read(join(home, ".playdreams", "var", "state", "env-audit.jsonl"));
    } catch {
      return "";
    }
  };
  return { home, pub, call, versions, read, auditText, close: () => server.close() };
}

test("applyEdits rename: in place, value and comments kept, later duplicates dropped", () => {
  const r = applyEdits("# mine\r\nOLD_NAME=v1\r\nX=1\r\nOLD_NAME=v2\r\n", [
    { key: "OLD_NAME", op: "rename", to: "NEW_NAME" },
  ]);
  assert.equal(r.text, "# mine\r\nNEW_NAME=v1\r\nX=1\r\n");
  assert.deepEqual(r.applied, ["OLD_NAME"]);
});

test("rename: a custom key and a deprecated alias, in place; registered keys refuse", async () => {
  const h = await harness(
    `# keep me\nMY_PARAM=${CANARY}\nRUNCOMFY_API_KEY=${CANARY}x\nOPENAI_API_KEY=${CANARY}y\n`,
  );
  try {
    let v = await h.versions();
    const a = await h.call({
      rename: { file: "project", from: "MY_PARAM", to: "MY_NEW_PARAM" },
      version: v.project,
    });
    assert.equal(a.status, 200, JSON.stringify(a.json));
    v = a.json.version;
    const b = await h.call({
      rename: { file: "project", from: "RUNCOMFY_API_KEY", to: "RUNCOMFY_TOKEN" },
      version: v.project,
    });
    assert.equal(b.status, 200, JSON.stringify(b.json));
    const text = h.read(join(h.home, ".env"));
    assert.equal(
      text,
      `# keep me\nMY_NEW_PARAM=${CANARY}\nRUNCOMFY_TOKEN=${CANARY}x\nOPENAI_API_KEY=${CANARY}y\n`,
    );
    v = b.json.version;
    const c = await h.call({
      rename: { file: "project", from: "OPENAI_API_KEY", to: "OTHER_KEY" },
      version: v.project,
    });
    assert.equal(c.json.code, "NOT_RENAMABLE");
    assert.match(h.auditText(), /"action":"rename","from":"MY_PARAM","to":"MY_NEW_PARAM"/);
    assert.ok(!h.auditText().includes(CANARY));
  } finally {
    h.close();
  }
});

test("rename refuses collisions, case variants, bad names and a stale version", async () => {
  const h = await harness(`MY_A=${CANARY}\nMY_B=${CANARY}2\nmy_c=${CANARY}3\n`);
  try {
    const v = await h.versions();
    const ask = (from, to, version = v.project) =>
      h.call({ rename: { file: "project", from, to }, version });
    assert.equal((await ask("MY_A", "MY_B")).json.code, "DEST_EXISTS");
    assert.equal((await ask("MY_A", "MY_C")).json.code, "CASE_CONFLICT");
    assert.equal((await ask("MY_A", "VITE_KEY")).json.code, "CLIENT_EXPOSED");
    assert.equal((await ask("MY_A", "bad name")).json.code, "BAD_KEY");
    assert.equal((await ask("MY_NONE", "MY_D")).json.code, "NOT_IN_FILE");
    assert.equal((await ask("MY_A", "MY_D", "stale")).json.code, "FILE_CHANGED");
    // A lowercase hand-written line may be renamed onto its own uppercase spelling.
    assert.equal((await ask("my_c", "MY_C")).status, 200);
    assert.match(h.read(join(h.home, ".env")), /^MY_A=.*\nMY_B=.*\nMY_C=/s);
  } finally {
    h.close();
  }
});

test("move: copied into the other file, then deleted from the source; collisions refused", async () => {
  const h = await harness(
    `OPENAI_API_KEY=${CANARY}\nMY_PARAM=${CANARY}p\n`,
    `GEMINI_API_KEY=${CANARY}g\nMY_PARAM=${CANARY}q\n`,
  );
  try {
    let v = await h.versions();
    const a = await h.call({
      move: { key: "OPENAI_API_KEY", from: "project", to: "publisher" },
      versions: v,
    });
    assert.equal(a.status, 200, JSON.stringify(a.json));
    assert.match(h.read(h.pub), new RegExp(`OPENAI_API_KEY=${CANARY}\\n`));
    assert.match(
      h.read(join(h.home, ".env")),
      /^# OPENAI_API_KEY=$/m,
      "a registered key keeps its slot",
    );
    v = a.json.version;
    const b = await h.call({
      move: { key: "MY_PARAM", from: "project", to: "publisher" },
      versions: v,
    });
    assert.equal(b.json.code, "TARGET_HAS_KEY");
    const c = await h.call({
      move: { key: "MY_PARAM", from: "project", to: "publisher" },
      versions: { ...v, publisher: "stale" },
    });
    assert.equal(c.json.code, "FILE_CHANGED");
    const d = await h.call({
      move: { key: "PUBLISHER_ENV_FILE", from: "project", to: "publisher" },
      versions: v,
    });
    assert.equal(d.json.code, "KEY_NOT_ALLOWED");
    const e = await h.call({
      move: { key: "NOT_THERE", from: "publisher", to: "project" },
      versions: v,
    });
    assert.equal(e.json.code, "NOT_IN_FILE");
    assert.match(h.auditText(), /"action":"move","from":"project","to":"publisher"/);
    assert.ok(!h.auditText().includes(CANARY));
  } finally {
    h.close();
  }
});

test("move needs a linked publisher file and two different files", async () => {
  const h = await harness(`OPENAI_API_KEY=${CANARY}\n`);
  try {
    const v = await h.versions();
    const a = await h.call({
      move: { key: "OPENAI_API_KEY", from: "project", to: "publisher" },
      versions: v,
    });
    assert.equal(a.status, 409);
    const b = await h.call({
      move: { key: "OPENAI_API_KEY", from: "project", to: "project" },
      versions: v,
    });
    assert.equal(b.json.code, "BAD_JSON");
  } finally {
    h.close();
  }
});

test("a failed source delete answers COPIED_NOT_REMOVED: both files hold it, no retry", async () => {
  let renames = 0;
  let failOn = Number.POSITIVE_INFINITY;
  const fs = {
    ...nodeFs,
    renameSync: (a, b) => {
      renames++;
      if (renames === failOn) throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
      return nodeFs.renameSync(a, b);
    },
  };
  const h = await harness(`MY_PARAM=${CANARY}\n`, "GEMINI_API_KEY=x\n", fs);
  try {
    const v = await h.versions();
    failOn = renames + 2; // the target write's rename passes, the source's fails
    const r = await h.call({
      move: { key: "MY_PARAM", from: "project", to: "publisher" },
      versions: v,
    });
    assert.equal(r.json.code, "COPIED_NOT_REMOVED");
    assert.equal(renames, failOn, "exactly one attempt at each file: no retry");
    assert.match(h.read(h.pub), /MY_PARAM=/);
    assert.match(h.read(join(h.home, ".env")), /MY_PARAM=/);
  } finally {
    h.close();
  }
});
