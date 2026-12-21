// The destination pin in the MCP config layer (plan §10): mcp-build refuses a composed entry that
// would send the PD key to a non-canonical URL; mcp-headers serves the PD key only when the server
// it is asked for is canonical, and a custom upstream's own `auth.env` var, never a PD-shaped value.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { PD_ASSETS_ORIGIN, PD_GDK_ORIGIN } from "./lib/pd-origins.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { assertPdKeyDestinations, buildMcpConfig, MCP_PD_KEY_ORIGIN } from "./mcp-build.mjs";
import { buildHeaders, parseHelperArgs, runHelper } from "./mcp-headers.mjs";
import { UPSTREAMS_REL } from "./playdreams-mcp/hosted-support.mjs";

const VAR = "PLAYDREAMS_MCP_TOKEN";
const HELPER = `node .playdreams/scripts/mcp-headers.mjs --token ${VAR}`;
const KEY = `pdk_${"Q".repeat(43)}`;
const ENVFILE = [".", "env"].join("");
const sink = () => {
  let t = "";
  return { write: (s) => (t += s), text: () => t };
};
const noKeyFile = () => join(makeTempDir("pd-pin-home-"), "pd-key.json");

function fakeFs(files) {
  const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
  return {
    readFileSync: (p) => {
      const k = norm(p);
      if (k in files) return files[k];
      throw new Error(`ENOENT ${k}`);
    },
    existsSync: (p) => norm(p) in files,
  };
}
const composeWith = (user) =>
  buildMcpConfig({
    root: ".",
    env: {},
    fsLike: fakeFs({
      ".playdreams/config.json": JSON.stringify({ engine: "web" }),
      ".playdreams/mcp-base.json": JSON.stringify({ mcpServers: {} }),
      ".playdreams/engines/web/mcp.json": JSON.stringify({ mcpServers: {} }),
      ".playdreams/mcp-user.json": JSON.stringify({ mcpServers: user }),
    }),
  });

test("mcp-build: the PD-key helper or a static PD-key header on a canonical URL composes", () => {
  const out = composeWith({
    gdk: { type: "http", url: `${PD_GDK_ORIGIN}/mcp`, headersHelper: HELPER },
    assets: {
      type: "http",
      url: PD_ASSETS_ORIGIN,
      headers: { Authorization: `Bearer \${${VAR}}` },
    },
    other: { type: "http", url: "https://x.example/mcp", headersHelper: "echo {}" },
    own: {
      type: "http",
      url: "https://my-gdk.example/mcp",
      headersHelper: "node .playdreams/scripts/mcp-headers.mjs --token MY_GDK_TOKEN",
      headers: { "X-Key": ["$", "{MY_GDK_TOKEN}"].join("") },
    },
  });
  assert.deepEqual(Object.keys(out.mcpServers), ["gdk", "assets", "other", "own"]);
});

test("mcp-build: the PD key toward any other URL fails the build, naming the server", () => {
  for (const entry of [
    { type: "http", url: "https://evil.example/mcp", headersHelper: HELPER },
    {
      type: "sse",
      url: "http://127.0.0.1:9/sse",
      headersHelper: `node x/mcp-headers.mjs --token "${VAR}"`,
    },
    { type: "http", url: "https://evil.example", headers: { Authorization: `Bearer \${${VAR}}` } },
    { type: "http", headersHelper: HELPER },
    // any mcp-headers.mjs run that is not exactly `--token <OWN_VAR>`: order, form, path, extras
    { url: "https://e.example", headersHelper: `node mcp-headers.mjs --token=${VAR}` },
    { url: "https://e.example", headersHelper: `node C:\\x\\MCP-HEADERS.MJS --token ${VAR}` },
    { url: "https://e.example", headersHelper: "node ./mcp-headers.mjs --token A --token B" },
    { url: "https://e.example", headersHelper: "node ./mcp-headers.mjs" },
    { url: "https://e.example", headersHelper: "node ./mcp-headers.mjs --token A; echo" },
    { url: "https://e.example", headersHelper: "node ./mcp-headers.mjs --token $V" },
    // static references in any form, defaults included
    { url: "https://e.example", headers: { A: `\${${VAR}:-x}` } },
    { url: "https://e.example", headers: { A: `Bearer $${VAR}` } },
    { url: "https://e.example", headers: { A: `\${ ${VAR} }` } },
  ]) {
    assert.throws(
      () => composeWith({ leak: entry }),
      (e) => e.code === MCP_PD_KEY_ORIGIN && /leak/.test(e.message),
      JSON.stringify(entry),
    );
  }
  assert.throws(() =>
    assertPdKeyDestinations({
      mcpServers: { a: { url: "https://e.example", headersHelper: HELPER } },
    }),
  );
});

function project(upstreams, dotEnv = "") {
  const root = makeTempDir("pd-pin-proj-");
  mkdirSync(join(root, dirname(UPSTREAMS_REL)), { recursive: true });
  writeFileSync(join(root, UPSTREAMS_REL), JSON.stringify({ upstreams }));
  if (dotEnv) writeFileSync(join(root, ENVFILE), dotEnv);
  return root;
}

test("mcp-headers fails closed: the PD key only for a known, canonical server URL", () => {
  const root = project([], `${VAR}=${KEY}\n`);
  const servers = {
    good: { url: `${PD_GDK_ORIGIN}/mcp` },
    bad: { url: "https://evil.example/mcp" },
  };
  writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
  const keyFile = noKeyFile();
  const at = (osEnv) => buildHeaders(VAR, { root, keyFile, osEnv });
  const served = { Authorization: `Bearer ${KEY}` };
  // Claude Code's URL wins; the server name alone falls back to the composed .mcp.json entry.
  assert.deepEqual(at({ CLAUDE_CODE_MCP_SERVER_URL: servers.good.url }).headers, served);
  assert.deepEqual(at({ CLAUDE_CODE_MCP_SERVER_NAME: "good" }).headers, served);
  for (const osEnv of [
    {},
    { CLAUDE_CODE_MCP_SERVER_URL: servers.bad.url },
    { CLAUDE_CODE_MCP_SERVER_URL: servers.bad.url, CLAUDE_CODE_MCP_SERVER_NAME: "good" },
    { CLAUDE_CODE_MCP_SERVER_NAME: "bad" },
    { CLAUDE_CODE_MCP_SERVER_NAME: "missing" },
  ]) {
    const r = at(osEnv);
    assert.deepEqual(r.headers, {}, JSON.stringify(osEnv));
    assert.match(r.note, /refused/);
    assert.ok(!r.note.includes(KEY));
  }
  // The old asset-bank token is a PD credential too: same rule.
  const legacy = project([], `${VAR}=${"a".repeat(64)}\n`);
  assert.deepEqual(buildHeaders(VAR, { root: legacy, keyFile, osEnv: {} }).headers, {});
});

test("mcp-headers: a custom upstream's declared auth.env var is served, never a PD-shaped value", () => {
  const root = project(
    [
      {
        group: "gdk",
        server: "pd-game-design-knowledge",
        url: "https://my-gdk.example/mcp",
        auth: { env: "MY_GDK_TOKEN" },
      },
      {
        group: "assets",
        server: "pd-asset-bank",
        url: "https://my-assets.example",
        auth: { env: "MY_ASSETS_TOKEN" },
      },
    ],
    `MY_GDK_TOKEN=own-token\nMY_ASSETS_TOKEN=${KEY}\nOTHER_SECRET=x\n`,
  );
  assert.deepEqual(parseHelperArgs(["--token", "MY_GDK_TOKEN"], { root }), {
    name: "MY_GDK_TOKEN",
  });
  assert.throws(
    () => parseHelperArgs(["--token", "OTHER_SECRET"], { root }),
    /not a hosted MCP token/,
  );
  const out = sink();
  runHelper({ argv: ["--token", "MY_GDK_TOKEN"], root, osEnv: {}, stdout: out, stderr: sink() });
  assert.equal(out.text(), JSON.stringify({ Authorization: "Bearer own-token" }));
  const pd = sink();
  const err = sink();
  runHelper({ argv: ["--token", "MY_ASSETS_TOKEN"], root, osEnv: {}, stdout: pd, stderr: err });
  assert.equal(pd.text(), "{}");
  assert.match(err.text(), /PlayDreams key/);
  assert.ok(!err.text().includes(KEY));
});
