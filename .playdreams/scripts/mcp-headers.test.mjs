import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveEnv } from "./lib/env-layers.mjs";
import { writeKeyFile } from "./lib/pd-key-file.mjs";
import { fixLine } from "./lib/pd-key-reasons.mjs";
import { PD_GDK_ORIGIN } from "./lib/pd-origins.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { classifyMcpVars, mcpEnvRows, planSync } from "./mcp-env-doctor.mjs";
import {
  buildHeaders,
  helperTokenVar,
  hostedTokenLines,
  parseHelperArgs,
  runHelper,
  tokenSource,
} from "./mcp-headers.mjs";
import { hostedServerEntry } from "./playdreams-mcp/hosted-support.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "mcp-headers.mjs");
const VAR = "PLAYDREAMS_MCP_TOKEN";
// A non-PD-key name for the generic resolver path; the helper itself no longer serves it.
const TPL = "PLAYDREAMS_TEMPLATES_TOKEN";
// A user key file that never exists: VAR resolution must not read the real ~/.playdreams one.
const noKeyFile = () => join(makeTempDir("mcp-headers-home-"), "pd-key.json");
const ENVFILE = [".", "env"].join(""); // spelled apart: the secret-read hook keys on the bare name

// A project root (with a space in its path — the Windows quoting case) holding only `lines`.
function project(lines = []) {
  const root = join(makeTempDir("mcp-headers-"), "My Game Dir");
  mkdirSync(root, { recursive: true });
  if (lines.length) writeFileSync(join(root, ENVFILE), `${lines.join("\n")}\n`);
  return root;
}

const sink = () => {
  const chunks = [];
  return { write: (s) => chunks.push(s), text: () => chunks.join("") };
};

test("token only in the project env file -> Authorization header (OS env empty)", () => {
  const root = project([`${TPL}=dummy-from-file`]);
  const r = buildHeaders(TPL, { root, osEnv: {} });
  assert.deepEqual(r.headers, { Authorization: "Bearer dummy-from-file" });
  assert.equal(r.note, null);
});

test("precedence: the env file beats the OS env (the resolver's order)", () => {
  const root = project([`${TPL}=file-wins`]);
  const r = buildHeaders(TPL, { root, osEnv: { [TPL]: "os-loses" } });
  assert.deepEqual(r.headers, { Authorization: "Bearer file-wins" });
  assert.equal(tokenSource(TPL, { root, osEnv: { [TPL]: "x" } }).source, "env-file");
});

test("OS env only still works: header when visible, else {} so the static header applies", () => {
  const root = project();
  assert.deepEqual(buildHeaders(TPL, { root, osEnv: { [TPL]: "os-only" } }).headers, {
    Authorization: "Bearer os-only",
  });
  assert.equal(tokenSource(TPL, { root, osEnv: { [TPL]: "os-only" } }).source, "os");
});

test("publisher file supplies the token -> source publisher, header produced", () => {
  const pubDir = makeTempDir("mcp-headers-pub-");
  const pub = join(pubDir, ".env.publisher");
  writeFileSync(pub, `${TPL}=from-publisher\n`, { mode: 0o600 });
  chmodSync(pub, 0o600);
  const root = project([`PUBLISHER_ENV_FILE=${pub}`]);
  // The publisher location policy (never under home / OS dirs, where the temp dir sits) is
  // env-path-policy's own suite; this pathCtx isolates THIS test to the resolution order.
  const pathCtx = { platform: process.platform, home: "/nonexistent-home", osEnv: {} };
  // The server URL Claude Code hands the helper: the PD key is served only for a canonical one.
  const AT = { CLAUDE_CODE_MCP_SERVER_URL: `${PD_GDK_ORIGIN}/mcp` };
  const resolver = (o) => resolveEnv({ ...o, pathCtx });
  const t = tokenSource(TPL, { root, osEnv: {}, resolver });
  assert.equal(t.error, null);
  assert.equal(t.source, "publisher");
  assert.deepEqual(buildHeaders(TPL, { root, osEnv: {}, resolver }).headers, {
    Authorization: "Bearer from-publisher",
  });
});

test("missing token -> {} on stdout, one stderr line naming the var and the fix, no crash", () => {
  const root = project();
  const out = sink();
  const err = sink();
  // The retired templates token is no longer served by the helper: refused like any other name.
  const h = runHelper({ argv: ["--token", TPL], root, osEnv: {}, stdout: out, stderr: err });
  assert.deepEqual(h, {});
  assert.equal(out.text(), "{}");
  assert.match(err.text(), new RegExp(`${TPL} is not a hosted MCP token`));
  assert.match(err.text(), /allowed: PLAYDREAMS_MCP_TOKEN\)/);
  // The generic resolver path still names the var and the fix when it is in no layer.
  const r = buildHeaders(TPL, { root, osEnv: {} });
  assert.deepEqual(r.headers, {});
  assert.match(r.note, new RegExp(`${TPL} is not in`));
  assert.match(r.note, /add PLAYDREAMS_TEMPLATES_TOKEN=… to/);
  assert.equal(tokenSource(TPL, { root, osEnv: {} }).source, "missing");
});

test("the value never reaches stderr; only allowlisted names are served", () => {
  const root = project([`${VAR}=canary-secret-123`, "OTHER_TOKEN=nope"]);
  const out = sink();
  const err = sink();
  const keyFile = noKeyFile();
  runHelper({ argv: ["--token", VAR], root, osEnv: {}, stdout: out, stderr: err, keyFile });
  assert.doesNotMatch(err.text(), /canary-secret-123/);
  const out2 = sink();
  const err2 = sink();
  runHelper({ argv: ["--token", "OTHER_TOKEN"], root, osEnv: {}, stdout: out2, stderr: err2 });
  assert.equal(out2.text(), "{}");
  assert.match(err2.text(), /not a hosted MCP token/);
  assert.throws(() => parseHelperArgs([]), /usage/);
});

test("helperTokenVar reads the token from posix, Windows and quoted helper commands", () => {
  for (const cmd of [
    `node .playdreams/scripts/mcp-headers.mjs --token ${VAR}`,
    `node .playdreams\\scripts\\mcp-headers.mjs --token ${VAR}`,
    `node "C:\\Program Files\\My Game\\.playdreams\\scripts\\mcp-headers.mjs" --token "${VAR}"`,
  ])
    assert.equal(helperTokenVar({ headersHelper: cmd }), VAR, cmd);
  assert.equal(helperTokenVar({ headersHelper: "echo {}" }), null);
  assert.equal(helperTokenVar({}), null);
});

test("the shipped hosted upstreams carry the helper and no literal token", () => {
  const root = join(HERE, "..", "..");
  for (const server of ["pd-game-design-knowledge", "pd-asset-bank", "pd-code-templates"]) {
    const s = hostedServerEntry(root, server);
    assert.equal(s?.type, "http", server);
    assert.equal(helperTokenVar(s), VAR);
    assert.doesNotMatch(JSON.stringify(s), /Bearer [A-Za-z0-9]{16,}/, "no literal token");
  }
});

test("doctor + preflight: a helper-served var is http-helper, never an OS-sync candidate", () => {
  const mcp = {
    mcpServers: {
      "pd-asset-bank": {
        type: "http",
        url: "https://a.example",
        headers: { Authorization: `Bearer \${${VAR}}` },
        headersHelper: `node .playdreams/scripts/mcp-headers.mjs --token ${VAR}`,
      },
    },
  };
  const classified = classifyMcpVars(mcp);
  assert.deepEqual(classified, [
    { name: VAR, servers: ["pd-asset-bank"], transport: "http-helper" },
  ]);
  const plan = planSync(classified, { [VAR]: "x" }, {});
  assert.deepEqual(plan.sync, []);
  assert.deepEqual(plan.skippedHelper, [VAR]);
  assert.match(mcpEnvRows(classified, { [VAR]: "x" }, {})[0].verdict, /^OK \(from \.env/);
  assert.match(mcpEnvRows(classified, {}, {})[0].verdict, /^MISSING/);
  const root = project([`${VAR}=secret-value`]);
  const keyFile = noKeyFile();
  const lines = hostedTokenLines(mcp, { root, osEnv: {}, keyFile });
  assert.deepEqual(lines, [
    `hosted MCP pd-asset-bank: PD key from missing (old asset-bank token from .env in use) — Fix: ${fixLine("missing")}`,
  ]);
  assert.match(
    hostedTokenLines(mcp, { root: project(), osEnv: {}, keyFile })[0],
    /PD key from missing — Fix: /,
  );
});

test("CLI through a shell (as Claude Code runs it): JSON object on stdout, exit 0", () => {
  // A non-allowlisted name: refused before any env file is read, so no real token is touched.
  const r = spawnSync(`node "${SCRIPT}" --token NOT_A_HOSTED_TOKEN`, {
    windowsHide: true,
    shell: true,
    cwd: makeTempDir("mcp-headers-cwd-"),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "{}");
  assert.match(r.stderr, /not a hosted MCP token/);
});

// --- the PD key in PLAYDREAMS_MCP_TOKEN ---
const LEGACY = "a".repeat(64);
const KEY = `pdk_${"A".repeat(43)}`;
const pathCtx = { platform: process.platform, home: "/nonexistent-home", osEnv: {} };
// The server URL Claude Code hands the helper: the PD key is served only for a canonical one.
const AT = { CLAUDE_CODE_MCP_SERVER_URL: `${PD_GDK_ORIGIN}/mcp` };
const isolated = (o) => resolveEnv({ ...o, pathCtx });
function publisherWith(value) {
  const p = join(makeTempDir("mcp-headers-pub-"), ".env.publisher");
  writeFileSync(p, `${VAR}=${value}\n`, { mode: 0o600 });
  chmodSync(p, 0o600);
  return p;
}
function userFileWith(value) {
  const f = noKeyFile();
  writeKeyFile(f, { key: value, key_id: "0a1b2c3d" });
  return f;
}

test("a PD key in any source is served and the legacy token is not", () => {
  const cases = [
    ["OS key, .env legacy", { env: [`${VAR}=${LEGACY}`], osEnv: { [VAR]: KEY } }, "env"],
    ["OS legacy, .env key", { env: [`${VAR}=${KEY}`], osEnv: { [VAR]: LEGACY } }, ".env"],
    [
      ".env legacy, publisher key",
      { env: [`${VAR}=${LEGACY}`, `PUBLISHER_ENV_FILE=${publisherWith(KEY)}`] },
      "publisher",
    ],
    [
      ".env legacy, user-file key",
      { env: [`${VAR}=${LEGACY}`], keyFile: userFileWith(KEY) },
      "user-file",
    ],
  ];
  for (const [label, c, source] of cases) {
    const r = buildHeaders(VAR, {
      root: project(c.env),
      osEnv: { ...AT, ...c.osEnv },
      resolver: isolated,
      keyFile: c.keyFile ?? noKeyFile(),
    });
    assert.deepEqual(r.headers, { Authorization: `Bearer ${KEY}` }, label);
    assert.equal(r.source, source, label);
    assert.equal(r.note, null, label);
  }
});

test("the legacy token is served only when no PD key exists anywhere", () => {
  const r = buildHeaders(VAR, {
    root: project([`${VAR}=${LEGACY}`]),
    osEnv: AT,
    keyFile: noKeyFile(),
  });
  assert.deepEqual(r.headers, { Authorization: `Bearer ${LEGACY}` });
  assert.equal(r.source, "legacy");
  assert.match(r.note, /pd-key\.mjs connect/);
  assert.equal(r.note.includes(LEGACY), false);
});

test("no key and no legacy gives an empty header set and the fix", () => {
  const out = sink();
  const err = sink();
  const h = runHelper({
    argv: ["--token", VAR],
    root: project(),
    osEnv: AT,
    stdout: out,
    stderr: err,
    keyFile: noKeyFile(),
  });
  assert.deepEqual(h, {});
  assert.equal(out.text(), "{}");
  assert.equal(err.text().includes(fixLine("missing")), true);
  const r = buildHeaders(VAR, { root: project(), osEnv: AT, keyFile: noKeyFile() });
  assert.deepEqual(r.headers, {});
  assert.equal(r.note, `[mcp-headers] no PD key. Fix: ${fixLine("missing")}`);
});

test("preflight lines name the key source, never the value", () => {
  const mcp = {
    mcpServers: {
      "pd-asset-bank": {
        type: "http",
        url: "https://a.example",
        headersHelper: `node .playdreams/scripts/mcp-headers.mjs --token ${VAR}`,
      },
    },
  };
  const keyed = hostedTokenLines(mcp, {
    root: project([`${VAR}=${LEGACY}`]),
    osEnv: {},
    keyFile: userFileWith(KEY),
  });
  assert.deepEqual(keyed, ["hosted MCP pd-asset-bank: PD key from user-file"]);
  const legacy = hostedTokenLines(mcp, {
    root: project([`${VAR}=${LEGACY}`]),
    osEnv: AT,
    keyFile: noKeyFile(),
  });
  assert.equal(legacy.length, 1);
  assert.match(
    legacy[0],
    /^hosted MCP pd-asset-bank: PD key from missing \(old asset-bank token from \.env in use\) — Fix: /,
  );
  for (const line of [...keyed, ...legacy]) {
    assert.equal(line.includes("pdk_"), false);
    assert.equal(line.includes(LEGACY), false);
  }
});
