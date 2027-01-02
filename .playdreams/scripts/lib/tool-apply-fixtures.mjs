// tool-apply-fixtures — test support for the tool-currency update classes: the cli.js sources of
// fixture packages (a stdio MCP server, a CLI with a --help surface) and project builders. Real
// packages are packed with lib/npm-fixtures.mjs and installed by real, OFFLINE npm.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { resolveExternal } from "./local-pkg.mjs";
import { writeJson } from "./mcp-external.mjs";
import { offlineRunner, packFixtures, tarballIntegrity } from "./npm-fixtures.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { applyCommand } from "./tool-currency-cli.mjs";
import { savePlan } from "./tool-plan.mjs";
import { listTxns } from "./tool-txn.mjs";

/** An absolute `file:` spec (forward slashes) — stays valid when a manifest is copied elsewhere. */
export const absSpec = (tgz) => `file:${tgz.replaceAll("\\", "/")}`;

/** cli.js of a minimal stdio MCP server offering `tools` ([{name, inputSchema}]). */
export const mcpServerSource = (tools) => `#!/usr/bin/env node
const tools = ${JSON.stringify(tools)};
let buf = "";
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
process.stdin.on("data", (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const m = JSON.parse(buf.slice(0, nl));
    buf = buf.slice(nl + 1);
    if (m.method === "initialize")
      out({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "0" } } });
    else if (m.method === "tools/list") out({ id: m.id, result: { tools } });
  }
});
setInterval(() => {}, 1000);
`;

/** context7's two tools with the argument shapes the harness sends; `drop` omits one. */
export const context7Tools = ({ drop } = {}) =>
  [
    {
      name: "resolve-library-id",
      inputSchema: {
        type: "object",
        properties: { libraryName: { type: "string" }, query: { type: "string" } },
        required: ["libraryName", "query"],
      },
    },
    {
      name: "query-docs",
      inputSchema: {
        type: "object",
        properties: { libraryId: { type: "string" }, query: { type: "string" } },
        required: ["libraryId", "query"],
      },
    },
  ].filter((t) => t.name !== drop);

/** cli.js of a CLI that prints `<version>` on --version and lists `commands` on --help. */
export const cliSource = (version, commands, { sub = {} } = {}) => `#!/usr/bin/env node
const a = process["argv"].slice(2); // bracket access: not a CLI signal for scripts-index;
const sub = ${JSON.stringify(sub)};
if (a.includes("--version") || a.includes("-V")) console.log(${JSON.stringify(version)});
else if (a.includes("--help")) console.log((sub[a[0]] ?? ${JSON.stringify(commands)}).join("\\n"));
`;

/** Save a plan exactly as `plan` would (24 h expiry) — the registry fetch replaced by fixture data. */
export function fixturePlan(root, fields, { now = Date.now() } = {}) {
  return savePlan(root, { schema: 1, os: process.platform, verified: false, ...fields }, { now });
}

/** A project whose mcp-external tree declares `deps` ({pkg: spec}) and is installed with `npm`. */
export function externalProject(root, deps, npm) {
  const ext = nodePath.join(root, ".playdreams/mcp-external");
  writeJson(nodeFs, nodePath.join(ext, "package.json"), {
    name: "playdreams-mcp-external",
    private: true,
    dependencies: deps,
  });
  writeJson(nodeFs, nodePath.join(ext, "active.json"), { schema: 1, tree: "." });
  const r = npm(["install", "--no-audit", "--no-fund"], { cwd: ext });
  if (!r.ok) throw new Error(`fixture npm install failed: ${r.output}`);
  return ext;
}

const C7 = "@upstash/context7-mcp";
const CLI_CMDS = ["run-tool", "wait-for-ready", "status", "--version"];

/**
 * The shared npm-mcp / npm-cli fixture world: context7 3.2.3 / 4.5.0 / 4.6.0 (4.6.0 drops a tool)
 * and unity-mcp-cli 0.72.1 / 1.7.0 / 1.8.0 (1.8.0 drops wait-for-ready), packed once; an offline
 * npm runner; project / plan / run helpers.
 */
export function npmWorld(prefix) {
  const w = { n: 0, C7 };
  w.T = makeTempDir(prefix);
  const srv = (drop) => mcpServerSource(context7Tools({ drop }));
  const cli = (v, cmds = CLI_CMDS) => ({
    name: "unity-mcp-cli",
    version: v,
    source: cliSource(v, cmds),
  });
  w.tgz = packFixtures(w.T, [
    { name: C7, version: "3.2.3", bin: ["context7-mcp"], source: srv() },
    { name: C7, version: "4.5.0", bin: ["context7-mcp"], source: srv() },
    { name: C7, version: "4.6.0", bin: ["context7-mcp"], source: srv("query-docs") },
    cli("0.72.1"),
    cli("1.7.0"),
    cli("1.8.0", ["run-tool", "status", "--version"]),
    // 4.7.0 has a postinstall that drops a marker: it shows WHEN lifecycle scripts run.
    {
      name: C7,
      version: "4.7.0",
      bin: ["context7-mcp"],
      scripts: { postinstall: "node cli.js --postinstall" },
      source: `if (process["argv"].includes("--postinstall")) {
  require("node:fs").writeFileSync(${JSON.stringify(nodePath.join(w.T, "postinstall-ran"))}, "x");
  process.exit(0);
}
${srv().replace(/^#!.*\n/, "")}`,
    },
  ]);
  w.marker = nodePath.join(w.T, "postinstall-ran");
  w.npm = offlineRunner(nodePath.join(w.T, "npm-cache"));
  w.specFor = (p) => absSpec(w.tgz[`${p.pkg}@${p.version}`]);
  w.ver = (root, pkg = C7) => resolveExternal(pkg, null, { root })?.version ?? null;
  w.project = ({ lock = true } = {}) => {
    const root = nodePath.join(w.T, `p${++w.n}`);
    const deps = {
      [C7]: w.specFor({ pkg: C7, version: "3.2.3" }),
      "unity-mcp-cli": w.specFor({ pkg: "unity-mcp-cli", version: "0.72.1" }),
    };
    externalProject(root, deps, w.npm);
    if (!lock) nodeFs.rmSync(nodePath.join(root, ".playdreams/mcp-external/package-lock.json"));
    return root;
  };
  w.plan = (root, version, extra = {}) =>
    fixturePlan(root, {
      tool: "context7",
      class: "npm-mcp",
      name: "context7",
      pkg: C7,
      bin: "context7-mcp",
      from: "3.2.3",
      version,
      integrity: tarballIntegrity(w.tgz[`${C7}@${version}`]),
      ...extra,
    });
  w.run = async (root, planId, opts = {}) => {
    const out = [];
    const code = await applyCommand(root, planId, {
      print: (s) => out.push(s),
      npm: w.npm,
      specFor: w.specFor,
      ...opts,
    });
    return { code, text: out.join("\n"), j: listTxns(root).at(-1) };
  };
  return w;
}
