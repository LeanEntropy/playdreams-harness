// Keys canary sweep (studio Keys plan §6): random canaries seeded in every env layer (project file,
// local file, a linked publisher file whose own PATH is a canary, the OS snapshot) in a secret key, a
// custom key, a publisher key, a deprecated alias and a path key. Then every studio/art tool, the
// Keys route (GET and every POST body, with and without the page key), the Keys markup, a capture
// clone and every file under .playdreams/var/ are searched for any canary and its 4-character tail.
// Fake canaries only, generated per run, so no allowlist of known strings can satisfy it.
import assert from "node:assert/strict";
import { randomBytes, randomInt } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { renderKeysPage } from "../sprite-studio-assets/keys-view.js";
import { scrubClone } from "../sprite-studio-assets/studio-capture-core.js";
import { ACTIONS, invoke } from "./action-registry.mjs";
import { createEnvSettingsRoutes, ENV_ROUTE } from "./env-settings-routes.mjs";
import { describeEnv } from "./env-settings-view.mjs";

const UP = "GHIJKLMNOPQRSTUVWXYZ";
const LO = "ghijklmnopqrstuvwxyz";
const pick = (s) => s[randomInt(s.length)];
// The tail alternates case (no hex, no English word), so finding it alone means a tail leaked.
const canary = () =>
  `pdcanary_${randomBytes(16).toString("hex")}${pick(UP)}${pick(LO)}${pick(UP)}${pick(LO)}`;
const C = {
  secret: canary(),
  custom: canary(),
  publisherKey: canary(),
  alias: canary(),
  path: canary(),
  local: canary(),
  os: canary(),
  pubDir: canary(),
};
const ALL = Object.values(C);
const TAILS = ALL.map((c) => c.slice(-4));
const localFetch = globalThis.fetch; // the sweep stubs fetch; the route test calls loopback only
const TOKEN = "t".repeat(64);
const PAGE_KEY = "k".repeat(64);

function assertClean(text, where) {
  const s = String(text);
  for (const c of ALL) assert.ok(!s.includes(c), `${where} carries a canary`);
  for (const t of TAILS) assert.ok(!s.includes(t), `${where} carries a canary tail`);
}

function project() {
  const root = makeTempDir("keys-egress-");
  const pubDir = join(makeTempDir("keys-egress-pub-"), C.pubDir);
  mkdirSync(pubDir, { recursive: true });
  const pub = join(pubDir, ".env.publisher");
  writeFileSync(pub, `GEMINI_API_KEY=${C.publisherKey}\n`, { mode: 0o600 });
  mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), "{}\n");
  writeFileSync(
    join(root, ".env"),
    [
      `PUBLISHER_ENV_FILE=${pub}`,
      `OPENAI_API_KEY=${C.secret}`,
      `MY_CUSTOM_PARAM=${C.custom}`,
      `RUNCOMFY_API_KEY=${C.alias}`,
      `GODOT_BIN=C:/${C.path}/godot.exe`,
      "",
    ].join("\n"),
  );
  writeFileSync(join(root, ".env.local"), `FIGMA_PAT=${C.local}\n`);
  return { root, osEnv: { TELEGRAM_BOT_TOKEN: C.os } };
}

const PATH_CTX = { platform: process.platform, home: "/no-such-home-dir", osEnv: {} };

function fakeHub() {
  return {
    focusedTab: () => null,
    hasTab: () => false,
    sendTo: () => 0,
    broadcast: () => {},
    requestState: async () => ({ tabs: [] }),
  };
}

async function quietly(fn) {
  const seen = [];
  const out = process.stdout.write;
  const err = process.stderr.write;
  const realFetch = globalThis.fetch;
  // Pass-through: the test runner reports on stdout too.
  process.stdout.write = (c, ...r) => {
    seen.push(String(c));
    return out.call(process.stdout, c, ...r);
  };
  process.stderr.write = (c, ...r) => {
    seen.push(String(c));
    return err.call(process.stderr, c, ...r);
  };
  globalThis.fetch = async () => {
    throw new Error("offline sweep");
  };
  try {
    return { value: await fn(), log: seen.join("") };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
    globalThis.fetch = realFetch;
  }
}

function walk(dir) {
  let out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    out = statSync(p).isDirectory() ? out.concat(walk(p)) : out.concat(p);
  }
  return out;
}

test("every studio and art tool answers without a canary, a tail or a canary path", async () => {
  const { root, osEnv } = project();
  const deps = {
    studio: { repoRoot: root, cfg: {} },
    env: { ...osEnv },
    envSnapshot: osEnv,
    hub: fakeHub(),
    ctx: { port: 9, token: TOKEN, pageKey: PAGE_KEY },
    bootstrap: { issue: () => "code" },
    opener: () => {},
  };
  const { value: answers, log } = await quietly(async () => {
    const got = [];
    for (const a of ACTIONS) {
      const run = invoke(a.name, a.sampleArgs ?? {}, { via: "mcp" }, { deps }).then(
        (r) => JSON.stringify(r ?? null),
        (e) => `${e?.code ?? ""} ${e?.message ?? e}`,
      );
      const timeout = new Promise((r) => setTimeout(() => r("timeout"), 5000).unref());
      got.push([a.name, await Promise.race([run, timeout])]);
    }
    return got;
  });
  assert.ok(answers.length > 20, "the sweep reached the tool list");
  for (const [name, text] of answers) assertClean(text, name);
  assertClean(log, "the tool log");
  for (const f of walk(join(root, ".playdreams", "var"))) assertClean(readFileSync(f), f);
});

test("the Keys route: GET and every POST body, with and without the page key", async () => {
  const { root, osEnv } = project();
  const ctx = { port: 0, token: TOKEN, pageKey: PAGE_KEY };
  const routes = createEnvSettingsRoutes({ ctx, home: root, osEnv, pathCtx: PATH_CTX });
  const server = createServer(async (req, res) => {
    if (!(await routes.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const origin = `http://127.0.0.1:${ctx.port}`;
  const call = async (method, body, key = PAGE_KEY) => {
    const headers = { "x-sprite-studio-token": TOKEN, Origin: origin };
    if (key) headers["x-pd-page-key"] = key;
    if (body) headers["Content-Type"] = "application/json";
    const r = await localFetch(`${origin}${ENV_ROUTE}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return r.text();
  };
  try {
    const { value: texts, log } = await quietly(async () => {
      const out = [await call("GET")];
      const v = JSON.parse(out[0]).version;
      const bodies = [
        {
          file: "project",
          version: v.project,
          changes: [{ key: "FIGMA_PAT", op: "set", value: C.local }],
        },
        { file: "project", version: "stale", changes: [{ key: "OPENAI_API_KEY", op: "clear" }] },
        {
          file: "project",
          version: v.project,
          changes: [{ key: "COMPANION_PORT", op: "set", value: C.secret }],
        },
        { setupPublisher: { path: join(root, C.pubDir, ".env.publisher") }, versions: v },
      ];
      for (const b of bodies) {
        out.push(await call("POST", b));
        out.push(await call("POST", b, null));
      }
      out.push(await call("POST", { display: true }, null));
      out.push(await call("GET"));
      const shown = await call("POST", { display: true });
      // Rename and move (stage 9): the server moves the value itself; answers carry none.
      const v2 = JSON.parse(await call("GET")).version;
      const rename = { file: "project", from: "MY_CUSTOM_PARAM", to: "MY_RENAMED_PARAM" };
      const renamed = await call("POST", { rename, version: v2.project });
      const move = { key: "OPENAI_API_KEY", from: "project", to: "publisher" };
      const moved = await call("POST", { move, versions: JSON.parse(renamed).version });
      const extra = [renamed, moved, await call("POST", { move, versions: v2 }, null)];
      return { out, shown, renamed, moved, extra };
    });
    for (const t of [...texts.out, ...texts.extra]) assertClean(t, "a Keys response");
    assert.equal(JSON.parse(texts.renamed).ok, true, "the rename ran");
    assert.equal(JSON.parse(texts.moved).ok, true, "the move ran");
    assert.match(texts.out.at(-2), /BAD_PAGE_KEY/, "display needs the page key");
    // The owner's display: masked secrets (tail allowed here only), the path in full, no full
    // secret, custom, alias, publisher or OS value.
    const d = JSON.parse(texts.shown).display;
    assert.equal(d.project.OPENAI_API_KEY, `********${C.secret.slice(-4)}`);
    assert.equal(d.project.MY_CUSTOM_PARAM, `********${C.custom.slice(-4)}`);
    assert.equal(d.project.GODOT_BIN, `C:/${C.path}/godot.exe`);
    assert.equal(d.publisher.GEMINI_API_KEY, `********${C.publisherKey.slice(-4)}`);
    for (const c of ALL.filter((x) => x !== C.path))
      assert.ok(!texts.shown.includes(c), "display carries no full value but a shown path");
    assert.ok(!("keys" in JSON.parse(texts.shown)), "display is its own body, never the view");
    assertClean(log, "the studio log");
    for (const f of walk(join(root, ".playdreams", "var"))) assertClean(readFileSync(f), f);
  } finally {
    server.close();
  }
});

// Every value-bearing node of the markup, with its content, removed: what a capture keeps.
const outsideSecretNodes = (html) =>
  html
    .replace(/<(\w+)\b[^>]*\bdata-pd-secret\b[^>]*>[^<]*<\/\1>/g, "")
    .replace(/<input\b[^>]*>/g, "");

test("with the owner's display, every mask, tail and path sits only in a data-pd-secret node", () => {
  const { root, osEnv } = project();
  const { view } = describeEnv(root, { osEnv, pathCtx: PATH_CTX });
  const display = {
    project: {
      OPENAI_API_KEY: `********${C.secret.slice(-4)}`,
      MY_CUSTOM_PARAM: `********${C.custom.slice(-4)}`,
      GODOT_BIN: `C:/${C.path}/godot.exe`,
    },
    publisher: { GEMINI_API_KEY: `********${C.publisherKey.slice(-4)}` },
  };
  const open = Object.fromEntries(view.groups.map((g) => [g.id, true]));
  const html = renderKeysPage(view, { canEdit: true, open, display });
  let rendered = 0;
  for (const file of ["project", "publisher"])
    for (const v of Object.values(display[file])) if (html.includes(v)) rendered++;
  assertClean(outsideSecretNodes(html), "the Keys markup outside secret nodes");
  assert.equal(rendered, 4, "every display text is rendered");
});

test("the Keys markup carries no canary in any state, and a capture clone blanks secret nodes", () => {
  const { root, osEnv } = project();
  const { view } = describeEnv(root, { osEnv, pathCtx: PATH_CTX });
  assertClean(JSON.stringify(view), "the view");
  const keys = ["OPENAI_API_KEY", "MY_CUSTOM_PARAM", "GODOT_BIN", "RUNCOMFY_API_KEY"];
  const open = Object.fromEntries(view.groups.map((g) => [g.id, true]));
  const states = [
    { open },
    { open, filter: "KEY" },
    ...keys.flatMap((key) =>
      ["project", "publisher"].flatMap((file) => [
        { open, editing: { key, file } },
        { open, deleting: { key, file } },
      ]),
    ),
    { open, setupPath: join(root, C.pubDir, ".env.publisher") },
  ];
  for (const canEdit of [true, false])
    for (const s of states) assertClean(renderKeysPage(view, { ...s, canEdit }), JSON.stringify(s));
  const node = { attrs: { "data-pd-secret": "" }, text: `********${TAILS[0]}` };
  const clone = {
    querySelectorAll: (sel) =>
      sel.includes("[data-pd-secret]")
        ? [
            {
              tagName: "CODE",
              attributes: [],
              removeAttribute() {},
              set textContent(v) {
                node.text = v;
              },
              remove() {
                node.text = "";
              },
            },
          ]
        : [],
  };
  scrubClone(clone);
  assertClean(node.text, "a capture clone");
});
