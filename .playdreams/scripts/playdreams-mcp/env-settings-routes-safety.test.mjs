// Keys write safety (Keys plan 3.4, stage 2): the version token binds the file (a relinked publisher
// file with identical bytes still answers FILE_CHANGED), a Windows ACL failure refuses the save and
// keeps the old file, and the publisher set-up checks the CANONICAL parent before it creates
// anything (an unresolvable parent is refused; a link into a forbidden root creates nothing).
// Fake canaries only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { createEnvSettingsRoutes, ENV_ROUTE } from "./env-settings-routes.mjs";

const TOKEN = "t".repeat(64);
const PAGE_KEY = "k".repeat(64);
const CANARY = `pdcanary_${randomBytes(8).toString("hex")}`;

async function harness({ env = "", pathCtx, ...opts } = {}) {
  const home = makeTempDir("env-safety-");
  writeFileSync(join(home, ".env"), env);
  const ctx = { port: 0, token: TOKEN, pageKey: PAGE_KEY };
  const routes = createEnvSettingsRoutes({
    ctx,
    home,
    osEnv: {},
    pathCtx: pathCtx ?? { platform: process.platform, home: "/no-such-home-dir", osEnv: {} },
    ...opts,
  });
  const server = createServer(async (req, res) => {
    if (!(await routes.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const origin = `http://127.0.0.1:${ctx.port}`;
  const call = async (method, body) => {
    const r = await fetch(`${origin}${ENV_ROUTE}`, {
      method,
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
  const envText = () => readFileSync(join(home, ".env"), "utf8");
  return { home, call, envText, close: () => server.close() };
}

function pubFile(text) {
  const p = join(makeTempDir("env-safety-pub-"), ".env.publisher");
  writeFileSync(p, text, { mode: 0o600 });
  return p;
}

test("a relinked publisher file with identical bytes answers FILE_CHANGED", async () => {
  const a = pubFile("OPENAI_API_KEY=same\n");
  const b = pubFile("OPENAI_API_KEY=same\n");
  const h = await harness({ env: `PUBLISHER_ENV_FILE=${a}\n` });
  try {
    const g = await h.call("GET");
    assert.ok(g.json.version.publisher);
    writeFileSync(join(h.home, ".env"), `PUBLISHER_ENV_FILE=${b}\n`);
    const r = await h.call("POST", {
      file: "publisher",
      version: g.json.version.publisher,
      changes: [{ key: "OPENAI_API_KEY", op: "set", value: CANARY }],
    });
    assert.deepEqual([r.status, r.json.code], [409, "FILE_CHANGED"]);
    assert.equal(
      readFileSync(b, "utf8"),
      "OPENAI_API_KEY=same\n",
      "the relinked file is untouched",
    );
  } finally {
    h.close();
  }
});

test("an ACL failure refuses the save (ACL_FAILED) and keeps the old file", async () => {
  const h = await harness({ env: "FIGMA_PAT=old\n", platform: "win32", acl: () => false });
  try {
    const g = await h.call("GET");
    const r = await h.call("POST", {
      file: "project",
      version: g.json.version.project,
      changes: [{ key: "FIGMA_PAT", op: "set", value: CANARY }],
    });
    assert.equal(r.json.code, "ACL_FAILED");
    assert.equal(h.envText(), "FIGMA_PAT=old\n");
    assert.deepEqual(
      readdirSync(h.home).filter((n) => n.includes(".pd-tmp-")),
      [],
      "no temp file is left",
    );
  } finally {
    h.close();
  }
});

test("set-up refuses a parent it cannot resolve, creating nothing", async () => {
  const h = await harness();
  try {
    const g = await h.call("GET");
    const dest = join(makeTempDir("env-safety-gone-"), "no", "such", ".env.publisher");
    const r = await h.call("POST", { setupPublisher: { path: dest }, versions: g.json.version });
    assert.equal(r.json.code, "PUBLISHER_UNVERIFIABLE");
    assert.equal(existsSync(dest), false);
    assert.doesNotMatch(h.envText(), /PUBLISHER_ENV_FILE/);
  } finally {
    h.close();
  }
});

test("set-up through a link into a forbidden root is refused before anything is created", async (t) => {
  const forbidden = makeTempDir("env-safety-home-");
  const link = join(makeTempDir("env-safety-link-"), "studio");
  try {
    symlinkSync(forbidden, link, "junction");
  } catch {
    return t.skip("this box cannot create a directory link");
  }
  const pathCtx = { platform: process.platform, home: forbidden, osEnv: {} };
  const h = await harness({ pathCtx });
  try {
    const g = await h.call("GET");
    const r = await h.call("POST", {
      setupPublisher: { path: join(link, ".env.publisher") },
      versions: g.json.version,
    });
    assert.equal(r.json.code, "PUBLISHER_PATH_REJECTED");
    assert.deepEqual(readdirSync(forbidden), [], "nothing was created in the forbidden root");
    assert.doesNotMatch(h.envText(), /PUBLISHER_ENV_FILE/);
  } finally {
    h.close();
  }
});

test("set-up creates at the canonical path and links it", async () => {
  const real = makeTempDir("env-safety-real-");
  mkdirSync(join(real, "sub"));
  const h = await harness();
  try {
    const g = await h.call("GET");
    const r = await h.call("POST", {
      setupPublisher: { path: join(real, "sub", ".env.publisher") },
      versions: g.json.version,
    });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.created, true);
    assert.ok(existsSync(join(real, "sub", ".env.publisher")));
  } finally {
    h.close();
  }
});
