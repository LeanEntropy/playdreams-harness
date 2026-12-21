import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyMcpVars,
  mcpEnvRows,
  planSync,
  renderReport,
  runDoctor,
  serverVars,
  verdictFor,
} from "./mcp-env-doctor.mjs";

// A fixture mirroring the real composed .mcp.json: two shim-launched stdio servers (their user vars
// live inside `--map` args), two HTTP servers whose bearer tokens are client-resolved ${VAR}s, and a
// plain stdio server with no config vars at all.
const MCP = {
  mcpServers: {
    "framelink-figma": {
      type: "stdio",
      command: "node",
      args: [
        ".playdreams/scripts/mcp-env-launch.mjs",
        "--map",
        "FIGMA_API_KEY=FIGMA_PAT",
        "--",
        "node",
        "figma/bin.js",
        "--stdio",
      ],
    },
    gopeak: {
      type: "stdio",
      command: "node",
      args: [
        ".playdreams/scripts/mcp-env-launch.mjs",
        "--map",
        "GODOT_PATH=GODOT_BIN",
        "--",
        "node",
        "gopeak/cli.js",
      ],
      env: { GOPEAK_TOOL_PROFILE: "compact" },
    },
    "pd-asset-bank": {
      type: "http",
      url: "https://asset-bank.example.workers.dev",
      headers: { Authorization: `Bearer \${PLAYDREAMS_MCP_TOKEN}` },
    },
    "pd-code-templates": {
      type: "http",
      url: "https://templates.example.workers.dev",
      headers: { Authorization: `Bearer \${PLAYDREAMS_MCP_TOKEN}` },
    },
    memory: { type: "stdio", command: "node", args: ["memory/index.js"] },
  },
};

function capture() {
  const chunks = [];
  return { out: { write: (s) => chunks.push(s) }, text: () => chunks.join("") };
}
function setxSpy(result = { ok: true, error: null }) {
  const calls = [];
  const fn = (arg) => {
    calls.push(arg);
    return result;
  };
  fn.calls = calls;
  return fn;
}

test(`serverVars: a --map SRC is stdio-shim; a \${VAR} in headers is http`, () => {
  assert.deepEqual(serverVars("framelink-figma", MCP.mcpServers["framelink-figma"]), [
    { name: "FIGMA_PAT", server: "framelink-figma", transport: "stdio-shim" },
  ]);
  assert.deepEqual(serverVars("pd-asset-bank", MCP.mcpServers["pd-asset-bank"]), [
    { name: "PLAYDREAMS_MCP_TOKEN", server: "pd-asset-bank", transport: "http" },
  ]);
  assert.deepEqual(serverVars("memory", MCP.mcpServers.memory), [], "no config vars");
});

test("classifyMcpVars: the two shim vars and the one http token, correctly transported", () => {
  assert.deepEqual(classifyMcpVars(MCP), [
    { name: "FIGMA_PAT", servers: ["framelink-figma"], transport: "stdio-shim" },
    { name: "GODOT_BIN", servers: ["gopeak"], transport: "stdio-shim" },
    {
      name: "PLAYDREAMS_MCP_TOKEN",
      servers: ["pd-asset-bank", "pd-code-templates"],
      transport: "http",
    },
  ]);
});

test("verdictFor covers every branch (shim: .env / OS / both / missing; http: OS / NEEDS-SYNC / missing)", () => {
  const shim = { transport: "stdio-shim" };
  const http = { transport: "http" };
  // shim: .env wins — a per-project value beats a global OS env var.
  assert.match(verdictFor(shim, { inDotEnv: true, inOsEnv: false }), /^OK \(from \.env/);
  // shim var only in OS env: the shim honors it as a global fallback, delivered, NOT missing.
  assert.match(verdictFor(shim, { inDotEnv: false, inOsEnv: true }), /^OK \(from OS env/);
  // shim var in BOTH: .env wins now, so report per-project .env delivery, NOT the OS env.
  assert.match(verdictFor(shim, { inDotEnv: true, inOsEnv: true }), /^OK \(from \.env/);
  assert.match(verdictFor(shim, { inDotEnv: false, inOsEnv: false }), /^MISSING/);
  assert.equal(verdictFor(http, { inDotEnv: true, inOsEnv: true }), "OK (in OS env)");
  assert.match(verdictFor(http, { inDotEnv: true, inOsEnv: false }), /^NEEDS SYNC/);
  assert.match(verdictFor(http, { inDotEnv: false, inOsEnv: false }), /^MISSING/);
});

test("planSync targets the http vars and NEVER a shim var, even when it's only in .env", () => {
  // Everything is present in .env; nothing in OS env. The two shim vars must still be excluded.
  const dotEnv = {
    FIGMA_PAT: "figma",
    GODOT_BIN: "C:/godot.exe",
    PLAYDREAMS_MCP_TOKEN: "ab",
  };
  const plan = planSync(classifyMcpVars(MCP), dotEnv, {});
  const names = plan.sync.map((t) => t.name);
  assert.deepEqual(names, ["PLAYDREAMS_MCP_TOKEN"]);
  assert.ok(!names.includes("GODOT_BIN") && !names.includes("FIGMA_PAT"), "shim vars never synced");
  assert.deepEqual(plan.skippedShim, ["FIGMA_PAT", "GODOT_BIN"]);
  assert.deepEqual(plan.collisions, []);
  assert.deepEqual(plan.missing, []);
});

test("planSync: http var in neither .env nor OS env is 'missing' (nothing to sync)", () => {
  const plan = planSync(classifyMcpVars(MCP), {}, {});
  assert.deepEqual(plan.sync, []);
  assert.deepEqual(plan.missing, ["PLAYDREAMS_MCP_TOKEN"]);
});

test("planSync: a different OS value is a collision, not a silent sync", () => {
  const dotEnv = { PLAYDREAMS_MCP_TOKEN: "new" };
  const osEnv = { PLAYDREAMS_MCP_TOKEN: "OLD" };
  const plan = planSync(classifyMcpVars(MCP), dotEnv, osEnv);
  assert.deepEqual(
    plan.collisions.map((c) => c.name),
    ["PLAYDREAMS_MCP_TOKEN"],
    "differing value → collision",
  );
  assert.deepEqual(plan.sync, [], "the matching token is already synced");
});

test("renderReport shows presence yes/no and flags NEEDS SYNC — never a value", () => {
  const rows = mcpEnvRows(classifyMcpVars(MCP), { PLAYDREAMS_MCP_TOKEN: "secret-xyz" }, {});
  const text = renderReport(rows).join("\n");
  assert.match(text, /MCP env resolution/);
  assert.match(text, /NEEDS SYNC/);
  assert.doesNotMatch(text, /secret-xyz/, "the report is presence-only, never a value");
});

test("dry-run (default) mutates NOTHING — the setx spy is never called", () => {
  const setx = setxSpy();
  const cap = capture();
  const r = runDoctor({
    argv: [],
    platform: "win32",
    out: cap.out,
    runSetx: setx,
    mcpJson: MCP,
    dotEnv: { PLAYDREAMS_MCP_TOKEN: "ab" },
    osEnv: {},
  });
  assert.equal(setx.calls.length, 0, "no setx in dry-run");
  assert.deepEqual(r.planned, ["PLAYDREAMS_MCP_TOKEN"]);
  assert.match(cap.text(), /DRY RUN/);
});

test("--fix (win32) setx's each http token with its value, and never a shim var", () => {
  const setx = setxSpy();
  const cap = capture();
  const dotEnv = {
    FIGMA_PAT: "figma-secret",
    GODOT_BIN: "C:/godot.exe",
    PLAYDREAMS_MCP_TOKEN: "ab-token",
  };
  const r = runDoctor({
    argv: ["--fix"],
    platform: "win32",
    out: cap.out,
    runSetx: setx,
    mcpJson: MCP,
    dotEnv,
    osEnv: {},
  });
  assert.deepEqual(
    setx.calls.map((c) => c.name),
    ["PLAYDREAMS_MCP_TOKEN"],
  );
  assert.equal(
    setx.calls[0].value,
    "ab-token",
    "setx receives the value (into the user's registry)",
  );
  assert.ok(!setx.calls.some((c) => c.name === "FIGMA_PAT" || c.name === "GODOT_BIN"));
  assert.deepEqual(r.synced, ["PLAYDREAMS_MCP_TOKEN"]);
  assert.match(cap.text(), /Restart Claude Code/);
  // The publisher file is optional: the rotate hint must not assume one exists.
  assert.match(cap.text(), /To rotate: update the value in \.env \(or in the publisher file/);
});

test("collision is skipped without --force and synced with it", () => {
  const dotEnv = { PLAYDREAMS_MCP_TOKEN: "new" };
  const osEnv = { PLAYDREAMS_MCP_TOKEN: "OLD" };

  const noForce = setxSpy();
  const cap1 = capture();
  runDoctor({
    argv: ["--fix"],
    platform: "win32",
    out: cap1.out,
    runSetx: noForce,
    mcpJson: MCP,
    dotEnv,
    osEnv,
  });
  assert.ok(!noForce.calls.some((c) => c.name === "PLAYDREAMS_MCP_TOKEN"), "collision skipped");
  assert.match(cap1.text(), /DIFFERENT value — skipped/);

  const forced = setxSpy();
  const cap2 = capture();
  const r = runDoctor({
    argv: ["--fix", "--force"],
    platform: "win32",
    out: cap2.out,
    runSetx: forced,
    mcpJson: MCP,
    dotEnv,
    osEnv,
  });
  assert.deepEqual(r.synced, ["PLAYDREAMS_MCP_TOKEN"], "--force overwrites the differing var");
});

test("--check-drift reports a differing OS var and syncs nothing", () => {
  const setx = setxSpy();
  const cap = capture();
  const r = runDoctor({
    argv: ["--check-drift"],
    platform: "win32",
    out: cap.out,
    runSetx: setx,
    mcpJson: MCP,
    dotEnv: { PLAYDREAMS_MCP_TOKEN: "new" },
    osEnv: { PLAYDREAMS_MCP_TOKEN: "OLD" },
  });
  assert.equal(setx.calls.length, 0, "check-drift never mutates");
  assert.deepEqual(r.drift, ["PLAYDREAMS_MCP_TOKEN"]);
  assert.match(cap.text(), /DRIFT: PLAYDREAMS_MCP_TOKEN/);
});

test("non-win32 --fix: placeholder to stdout; the real value goes only to a --profile file", () => {
  const appended = [];
  const cap = capture();
  runDoctor({
    argv: ["--fix", "--profile", "/home/u/.bashrc"],
    platform: "linux",
    out: cap.out,
    appendProfile: (line) => appended.push(line),
    mcpJson: MCP,
    dotEnv: { PLAYDREAMS_MCP_TOKEN: "unix-secret" },
    osEnv: {},
  });
  assert.doesNotMatch(cap.text(), /unix-secret/, "stdout never carries the value");
  assert.match(cap.text(), /export PLAYDREAMS_MCP_TOKEN=…/, "placeholder export line only");
  assert.ok(
    appended.some((l) => l.includes("unix-secret")),
    "the real value is written only to the profile FILE",
  );
});

// The invariant, exercised end-to-end: a sentinel token value must NOT surface in stdout across the
// report, dry-run, and fix modes — presence/shape only. The value reaches setx (registry) and a
// profile file, never the console.
test("secret-safety: a sentinel value never appears in stdout across report / dry-run / fix", () => {
  const SENTINEL = "S3NT1NEL-do-not-print-me";
  const dotEnv = {
    FIGMA_PAT: SENTINEL,
    GODOT_BIN: SENTINEL,
    PLAYDREAMS_MCP_TOKEN: SENTINEL,
  };
  // report
  const report = renderReport(mcpEnvRows(classifyMcpVars(MCP), dotEnv, {})).join("\n");
  assert.doesNotMatch(report, new RegExp(SENTINEL));
  // dry-run
  const d = capture();
  runDoctor({
    argv: [],
    platform: "win32",
    out: d.out,
    runSetx: setxSpy(),
    mcpJson: MCP,
    dotEnv,
    osEnv: {},
  });
  assert.doesNotMatch(d.text(), new RegExp(SENTINEL), "dry-run stdout is value-free");
  // fix (win32) — setx receives the value, stdout does not
  const setx = setxSpy();
  const f = capture();
  runDoctor({
    argv: ["--fix"],
    platform: "win32",
    out: f.out,
    runSetx: setx,
    mcpJson: MCP,
    dotEnv,
    osEnv: {},
  });
  assert.doesNotMatch(f.text(), new RegExp(SENTINEL), "fix stdout is value-free");
  assert.equal(
    setx.calls[0].value,
    SENTINEL,
    "the value did reach setx (the impure edge), just not stdout",
  );
});

test("parse error and empty .mcp.json degrade gracefully", () => {
  const cap = capture();
  const r = runDoctor({
    argv: ["--bogus"],
    platform: "win32",
    out: cap.out,
    mcpJson: MCP,
    dotEnv: {},
    osEnv: {},
  });
  assert.equal(r.ok, false);
  assert.match(cap.text(), /unknown flag/);
  const cap2 = capture();
  const r2 = runDoctor({
    argv: [],
    platform: "win32",
    out: cap2.out,
    mcpJson: { mcpServers: {} },
    dotEnv: {},
    osEnv: {},
  });
  assert.match(cap2.text(), /no \$\{VAR\}/, "empty config → empty report, no crash");
  assert.deepEqual(r2.synced, []);
});

const MCP_JSON_WITH_ASSET_BANK_AND_UNITY = {
  mcpServers: {
    "pd-asset-bank": {
      type: "http",
      url: "https://asset-bank.example.test/mcp",
      headers: { Authorization: `Bearer \${PLAYDREAMS_MCP_TOKEN}` },
    },
    unity: {
      type: "http",
      url: "http://127.0.0.1:1/mcp",
      headers: { Authorization: `Bearer \${UNITY_MCP_TOKEN}` },
    },
  },
};

test("--fix syncs the allowlisted token only, prints its removal command, refuses UNITY_MCP_*, never a value", () => {
  const CANARY = "fake-canary-6c0e3b";
  const lines = [];
  const setxCalls = [];
  runDoctor({
    root: "/proj",
    argv: ["--fix"],
    osEnv: {},
    platform: "win32",
    out: { write: (s) => lines.push(s) },
    runSetx: ({ name }) => {
      setxCalls.push(name);
      return { ok: true };
    },
    mcpJson: MCP_JSON_WITH_ASSET_BANK_AND_UNITY,
    dotEnv: { PLAYDREAMS_MCP_TOKEN: CANARY, UNITY_MCP_TOKEN: CANARY },
  });
  const text = lines.join("");
  assert.deepEqual(setxCalls, ["PLAYDREAMS_MCP_TOKEN"]);
  assert.match(text, /reg delete HKCU\\Environment \/v PLAYDREAMS_MCP_TOKEN \/f/);
  assert.match(text, /UNITY_MCP_TOKEN.*never persisted/);
  assert.ok(!text.includes(CANARY));
});

test("non-win32 --fix prints the removal line for each exported token, names only", () => {
  const cap = capture();
  runDoctor({
    argv: ["--fix"],
    platform: "linux",
    out: cap.out,
    mcpJson: MCP,
    dotEnv: { PLAYDREAMS_MCP_TOKEN: "fake-a" },
    osEnv: {},
  });
  assert.match(cap.text(), /remove the line "export PLAYDREAMS_MCP_TOKEN=…"/);
  assert.doesNotMatch(cap.text(), /fake-a|fake-b/);
});
