// Keys page route: canary values cross EVERY branch (successful set, clear and publisher
// setup included, not only the errors) and none may come back in a response, an error, the studio
// log (stdout/stderr), the audit file or the env-changed message. Fake canaries only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { spawnSyncCmd } from "../lib/env-child.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { createEnvSettingsRoutes, ENV_ROUTE, envAckChannel } from "./env-settings-routes.mjs";

const TOKEN = "t".repeat(64);
const PAGE_KEY = "k".repeat(64);
const rand = (n) => randomBytes(n).toString("hex");
const CANARIES = [`pdcanary_${rand(8)}`, `sk-${rand(16)}`, `ghp_${rand(20)}`];
const PATH_CTX = { platform: process.platform, home: "/no-such-home-dir", osEnv: {} };

// Every byte written to stdout/stderr while `fn` runs (the worker's output IS the studio log).
async function capture(fn) {
  const seen = [];
  const out = process.stdout.write;
  const err = process.stderr.write;
  process.stdout.write = (c, ...r) => {
    seen.push(String(c));
    return out.call(process.stdout, c, ...r);
  };
  process.stderr.write = (c, ...r) => {
    seen.push(String(c));
    return err.call(process.stderr, c, ...r);
  };
  try {
    return { value: await fn(), log: seen.join("") };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

function assertClean(text, where) {
  for (const c of CANARIES) assert.ok(!String(text).includes(c), `${where} carries a canary`);
}

async function harness({ env = "", remote, git = false } = {}) {
  const home = makeTempDir("env-routes-");
  if (git) spawnSyncCmd("git", ["init", "-q", home], { windowsHide: true });
  writeFileSync(join(home, ".env"), env);
  const ctx = { port: 0, token: TOKEN, pageKey: PAGE_KEY };
  const saved = [];
  const routes = createEnvSettingsRoutes({
    ctx,
    home,
    osEnv: {},
    pathCtx: PATH_CTX,
    remote,
    onSaved: async () => {
      saved.push(true);
      return ["FIGMA_PAT"];
    },
  });
  const server = createServer(async (req, res) => {
    if (!(await routes.handle(req, res))) res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ctx.port = server.address().port;
  const origin = `http://127.0.0.1:${ctx.port}`;
  const call = async (method, body, { key = PAGE_KEY, host, orig = origin } = {}) => {
    const headers = { "x-sprite-studio-token": TOKEN };
    if (orig) headers.Origin = orig;
    if (host) headers.Host = host;
    if (key) headers["x-pd-page-key"] = key;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(`${origin}${ENV_ROUTE}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    return { status: r.status, text, json: JSON.parse(text) };
  };
  // A request with a chosen Host header (fetch always sends the real one).
  const raw = (hostHeader) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: ctx.port,
          path: ENV_ROUTE,
          method: "POST",
          headers: {
            Host: hostHeader,
            "x-sprite-studio-token": TOKEN,
            Origin: origin,
            "x-pd-page-key": PAGE_KEY,
            "Content-Type": "application/json",
          },
        },
        (res) => {
          let b = "";
          res.on("data", (c) => (b += c));
          res.on("end", () => resolve(JSON.parse(b)));
        },
      );
      req.on("error", reject);
      req.end("{}");
    });
  const envText = () => readFileSync(join(home, ".env"), "utf8");
  return { home, call, raw, envText, saved, close: () => server.close() };
}

const audit = (home) => {
  const p = join(home, ".playdreams", "var", "state", "env-audit.jsonl");
  return existsSync(p) ? readFileSync(p, "utf8") : "";
};

test("a successful set, replace and clear write the file and leak no canary anywhere", async () => {
  const h = await harness({ env: "# Figma token\n# FIGMA_PAT=\nGODOT_BIN=C:/godot.exe\n" });
  try {
    const { value: rows, log } = await capture(async () => {
      const out = [];
      let g = await h.call("GET");
      out.push(g);
      for (const c of CANARIES) {
        const r = await h.call("POST", {
          file: "project",
          version: g.json.version.project,
          changes: [{ key: "FIGMA_PAT", op: "set", value: c }],
        });
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(r.json.applied, ["FIGMA_PAT"]);
        assert.ok(h.envText().includes(c), "the value reached the file");
        out.push(r);
        g = r;
      }
      const custom = await h.call("POST", {
        file: "project",
        version: g.json.version.project,
        changes: [{ key: "MY_CUSTOM_TOKEN", op: "set", value: CANARIES[0] }],
      });
      assert.equal(custom.status, 200, custom.text);
      out.push(custom);
      const cleared = await h.call("POST", {
        file: "project",
        version: custom.json.version.project,
        changes: [{ key: "FIGMA_PAT", op: "clear" }],
      });
      assert.equal(cleared.status, 200, cleared.text);
      out.push(cleared);
      return out;
    });
    for (const r of rows) assertClean(r.text, "a response");
    assertClean(log, "the studio log");
    assertClean(audit(h.home), "the audit");
    assert.match(h.envText(), /^FIGMA_PAT=$/m, "clear writes KEY=");
    assert.match(h.envText(), /# --- Added in Studio Settings ---/);
    const last = rows.at(-1).json;
    for (const r of rows)
      for (const k of r.json.keys)
        assert.ok(!("value" in k) && !("values" in k), `${k.key}: the view is value-free`);
    assert.ok(!rows.some((r) => r.text.includes("C:/godot.exe")), "no path in GET or a write");
    const custom = last.keys.find((k) => k.key === "MY_CUSTOM_TOKEN");
    assert.equal(custom.secret, true, "a custom key counts as secret");
    assert.equal(custom.value, undefined);
    assert.deepEqual(last.restart, [], "no .mcp.json here: nothing to reconnect");
    const rowsOf = audit(h.home).trim().split("\n").map(JSON.parse);
    assert.deepEqual(Object.keys(rowsOf[0]).sort(), ["action", "actor", "at", "file", "key"]);
    assert.equal(h.saved.length, 5, "every save refreshed the env");
  } finally {
    h.close();
  }
});

test("errors on every branch name keys only: bad version, bad key, bad value, use setup", async () => {
  const h = await harness({ env: "FIGMA_PAT=old\n" });
  try {
    const { value: rows, log } = await capture(async () => {
      const g = await h.call("GET");
      const v = g.json.version.project;
      const one = (changes, version = v, file = "project") =>
        h.call("POST", { file, version, changes });
      return [
        await one([{ key: "FIGMA_PAT", op: "set", value: CANARIES[0] }], "stale"),
        await one([{ key: "bad key", op: "set", value: CANARIES[1] }]),
        await one([{ key: "COMPANION_PORT", op: "set", value: CANARIES[2] }]),
        await one([{ key: "FIGMA_PAT", op: "set", value: `${CANARIES[0]}\nX=1` }]),
        await one([{ key: "PUBLISHER_ENV_FILE", op: "set", value: CANARIES[1] }]),
        await one([{ key: "FIGMA_PAT", op: "set", value: CANARIES[2] }], v, "publisher"),
      ];
    });
    assert.deepEqual(
      rows.map((r) => [r.status, r.json.code]),
      [
        [409, "FILE_CHANGED"],
        [400, "BAD_KEY"],
        [400, "BAD_VALUE"],
        [400, "BAD_VALUE"],
        [400, "USE_SETUP"],
        [409, "NO_PUBLISHER"],
      ],
    );
    for (const r of rows) assertClean(r.text, "an error response");
    assertClean(log, "the studio log");
    assert.equal(h.envText(), "FIGMA_PAT=old\n", "nothing was written");
    assert.equal(audit(h.home), "");
  } finally {
    h.close();
  }
});

test("the version token hides size and moves on an equal-size edit", async () => {
  const h = await harness({ env: "FIGMA_PAT=aaaa\n" });
  try {
    const a = (await h.call("GET")).json.version.project;
    assert.equal(a, (await h.call("GET")).json.version.project, "stable for the same bytes");
    writeFileSync(join(h.home, ".env"), "FIGMA_PAT=bbbb\n");
    const b = (await h.call("GET")).json.version.project;
    assert.notEqual(a, b, "an equal-size edit changes it");
    writeFileSync(join(h.home, ".env"), `FIGMA_PAT=${"c".repeat(4000)}\n`);
    const c = (await h.call("GET")).json.version.project;
    assert.equal(c.length, a.length, "the token's length says nothing about the file");
  } finally {
    h.close();
  }
});

test("publisher setup creates the file, links it, and edits there leak nothing", async () => {
  const h = await harness({ env: "" });
  const dir = makeTempDir("env-pub-");
  const dest = join(dir, ".env.publisher");
  try {
    const { value: rows, log } = await capture(async () => {
      const g = await h.call("GET");
      const s = await h.call("POST", {
        setupPublisher: { path: dest },
        versions: g.json.version,
      });
      assert.equal(s.status, 200, s.text);
      assert.equal(s.json.created, true);
      const e = await h.call("POST", {
        file: "publisher",
        version: s.json.version.publisher,
        changes: [{ key: "OPENAI_API_KEY", op: "set", value: CANARIES[1] }],
      });
      assert.equal(e.status, 200, e.text);
      const again = await h.call("POST", {
        setupPublisher: { path: dest },
        versions: e.json.version,
      });
      const refused = await h.call("POST", {
        file: "publisher",
        version: e.json.version.publisher,
        changes: [{ key: "VITE_KEY", op: "set", value: CANARIES[0] }],
      });
      return [g, s, e, again, refused];
    });
    const [, s, e, again, refused] = rows;
    assert.ok(readFileSync(dest, "utf8").includes(CANARIES[1]));
    assert.match(readFileSync(join(h.home, ".env"), "utf8"), /^PUBLISHER_ENV_FILE=/m);
    assert.equal(again.status, 200, "an existing file is linked, never overwritten");
    assert.equal(again.json.created, false);
    assert.ok(readFileSync(dest, "utf8").includes(CANARIES[1]), "the file survived");
    assert.equal(refused.json.code, "CLIENT_EXPOSED", "client prefixes are refused in every file");
    const leaf = dir.replaceAll("\\", "/").split("/").at(-1);
    assert.ok(!s.text.includes(leaf), "the publisher path appears nowhere in the answer");
    const link = s.json.keys.find((x) => x.key === "PUBLISHER_ENV_FILE");
    assert.deepEqual([link.inFile.project, link.value, link.values], [true, undefined, undefined]);
    const k = e.json.keys.find((x) => x.key === "OPENAI_API_KEY");
    assert.equal(k.source, "publisher");
    assert.equal(k.value, undefined, "a secret never carries a value");
    if (process.platform !== "win32") assert.equal(statSync(dest).mode & 0o777, 0o600);
    for (const r of rows) assertClean(r.text, "a response");
    assertClean(log, "the studio log");
    assertClean(audit(h.home), "the audit");
  } finally {
    h.close();
  }
});

test("a declared but missing publisher file refuses edits with its code", async () => {
  const dir = makeTempDir("env-pub-missing-");
  const h = await harness({ env: `PUBLISHER_ENV_FILE=${join(dir, ".env.publisher")}\n` });
  try {
    const g = await h.call("GET");
    const pub = g.json.files.find((f) => f.id === "publisher");
    assert.deepEqual(
      [pub.declared, pub.present, pub.ok, pub.code],
      [true, false, false, "PUBLISHER_MISSING"],
    );
    const r = await h.call("POST", {
      file: "publisher",
      version: g.json.version.project,
      changes: [{ key: "OPENAI_API_KEY", op: "set", value: CANARIES[0] }],
    });
    assert.equal(r.json.code, "PUBLISHER_MISSING");
    assertClean(r.text, "the refusal");
  } finally {
    h.close();
  }
});

test("a target git does not ignore is refused before anything is written", async (t) => {
  const probe = spawnSyncCmd("git", ["--version"], { windowsHide: true });
  if (probe.error) return t.skip("git is not on PATH");
  const h = await harness({ env: "FIGMA_PAT=old\n", git: true });
  try {
    const g = await h.call("GET");
    const r = await h.call("POST", {
      file: "project",
      version: g.json.version.project,
      changes: [{ key: "FIGMA_PAT", op: "set", value: CANARIES[0] }],
    });
    assert.equal(r.json.code, "NOT_IGNORED");
    assertClean(r.text, "the refusal");
    assert.equal(h.envText(), "FIGMA_PAT=old\n");
  } finally {
    h.close();
  }
});

test("a held lock times out as LOCKED without writing", async () => {
  const h = await harness({ env: "FIGMA_PAT=old\n" });
  try {
    writeFileSync(join(h.home, ".env.pd-lock"), "");
    const g = await h.call("GET");
    const r = await h.call("POST", {
      file: "project",
      version: g.json.version.project,
      changes: [{ key: "FIGMA_PAT", op: "set", value: CANARIES[0] }],
    });
    assert.equal(r.json.code, "LOCKED");
    assertClean(r.text, "the refusal");
    assert.equal(h.envText(), "FIGMA_PAT=old\n");
  } finally {
    h.close();
  }
});

test("no page key, a bad Host or Origin and a non-loopback caller answer 403", async () => {
  const body = {
    file: "project",
    version: "x",
    changes: [{ key: "FIGMA_PAT", op: "set", value: CANARIES[0] }],
  };
  const h = await harness({ env: "" });
  try {
    assert.equal((await h.call("POST", body, { key: null })).json.code, "BAD_PAGE_KEY");
    assert.equal((await h.raw("evil.test")).code, "BAD_HOST");
    assert.equal(
      (await h.call("POST", body, { orig: "http://evil.test" })).json.code,
      "BAD_ORIGIN",
    );
    assert.equal(h.envText(), "");
  } finally {
    h.close();
  }
  const far = await harness({ env: "", remote: () => "10.0.0.7" });
  try {
    const r = await far.call("GET");
    assert.equal(r.status, 403);
    assert.equal(r.json.code, "NOT_LOOPBACK");
  } finally {
    far.close();
  }
});

test("the env-changed message carries key names only and resolves on the ack", async () => {
  const sent = [];
  const listeners = [];
  const port = { on: (_e, f) => listeners.push(f) };
  const changed = envAckChannel(port, (m) => {
    sent.push(m);
    for (const f of listeners) f({ type: "env-ack", id: m.id });
  });
  assert.equal(await changed(["FIGMA_PAT", "GODOT_BIN"]), true);
  assert.deepEqual(sent, [
    { type: "env-changed", id: sent[0].id, keys: ["FIGMA_PAT", "GODOT_BIN"] },
  ]);
  assertClean(JSON.stringify(sent), "the env-changed message");
  const lonely = envAckChannel({ on() {} }, () => {}, 20);
  const keep = setTimeout(() => {}, 1000); // the channel's own timer is unref'd
  assert.equal(await lonely(["X"]), false, "no ack: the save still answers");
  clearTimeout(keep);
});
