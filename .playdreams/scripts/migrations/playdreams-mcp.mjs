// The unified `playdreams` MCP migration (plan Phase 4, Migration and rollout item 2), modelled on
// migrations/pd-gdk.mjs and run by update-harness through post-update.mjs (lib/update-post-steps).
// It probes the new server with ONE node spawn (initialize + tools/list; probe mode starts no studio
// and makes no hosted call). Only after the probe passes does it, in order: add the
// mcp__playdreams__ names to .claude/settings{,.local}.json beside the kept old entries
// (renameSettings), drop the pd- entries from .mcp.json (every other entry kept, missing composed
// ones added), write .codex/config.toml [mcp_servers.playdreams], and set config.json
// `mcp.unified: true`. A failed probe touches nothing but the recorded state. State lives in
// .playdreams/var/state/migrations.json under `playdreamsMcp` (done | pending) and
// `playdreamsMcpProbe`. The old pd-* layout is retired (no rollback): once done it runs again only
// for a project rolled back by hand (`mcp.unified` off or pd-* servers back in .mcp.json), which it
// migrates to the unified layout like a first run.
//   node .playdreams/scripts/migrations/playdreams-mcp.mjs [--root <dir>] [--status] [--json]
// Prints its lines and exits 0 always: the update never fails because of the migration.
import "../lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "../entrypoint.mjs";
import { syncCodexConfig } from "../lib/codex-mcp-config.mjs";
import { spawnSync } from "../lib/env-child.mjs";
import { legacyLayoutServers } from "../lib/mcp-legacy-layout.mjs";
import { renameSettings, unifiedPrefixOf } from "../lib/mcp-renamed.mjs";
import { buildMcpConfig, MCP_FRAGMENT_PENDING } from "../mcp-build.mjs";
import { readMigrations, writeMigrations } from "./pd-gdk.mjs";

export const STATE_KEY = "playdreamsMcp";
export const PROBE_KEY = "playdreamsMcpProbe";
export const PROBE_ENV = "PD_MCP_PROBE";
const P = "[playdreams-mcp]";
const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, "..", "playdreams-mcp", "server.mjs");
const ALLOW_ALL = "mcp__playdreams__*";
const RERUN = "re-run node .playdreams/scripts/migrations/playdreams-mcp.mjs";

const readObject = (p) => {
  try {
    const v = JSON.parse(nodeFs.readFileSync(p, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};
function writeAtomic(p, data) {
  nodeFs.mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  nodeFs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  nodeFs.renameSync(tmp, p);
}

/** The probe verdict from the server's stdout: pd_status listed, plus godot_* when `godot`. Pure. */
export function probeVerdict(stdout, { godot = false } = {}) {
  const msgs = [];
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    try {
      msgs.push(JSON.parse(line));
    } catch {
      /* not a JSON-RPC frame */
    }
  }
  const init = msgs.find((m) => m?.id === 1)?.result;
  const tools = msgs.find((m) => m?.id === 2)?.result?.tools;
  if (init?.serverInfo?.name !== "playdreams")
    return { status: "fail", reason: "no playdreams initialize answer" };
  if (!Array.isArray(tools)) return { status: "fail", reason: "no tools/list answer" };
  const names = tools.map((t) => t?.name);
  if (!names.includes("pd_status")) return { status: "fail", reason: "pd_status not listed" };
  if (godot && !names.some((n) => String(n).startsWith("godot_")))
    return { status: "fail", reason: "no godot_* tools listed (Godot bundle did not load)" };
  return { status: "pass", tools: names.length };
}

/** The real probe: one node spawn of the server in probe mode, fed initialize + tools/list. */
export function probeServer(root, { env = process.env, timeoutMs = 30_000 } = {}) {
  const frames = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "pd-update" },
      },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
  ];
  const r = spawnSync("node", [SERVER], {
    cwd: root,
    input: `${frames.map((f) => JSON.stringify(f)).join("\n")}\n`,
    encoding: "utf8",
    timeout: timeoutMs,
    harnessChild: true,
    env: { ...env, CLAUDE_PROJECT_DIR: root, [PROBE_ENV]: "1" },
  });
  if (r.error) return { status: "unverifiable", reason: r.error.code ?? r.error.message };
  const engine = readObject(join(root, ".playdreams", "config.json"))?.engine;
  return probeVerdict(r.stdout, { godot: engine === "godot" });
}

function applySettings(root) {
  const lines = [];
  for (const [rel, main] of [
    [".claude/settings.json", true],
    [".claude/settings.local.json", false],
  ]) {
    const p = join(root, rel);
    const parsed = readObject(p);
    if (!parsed) {
      if (main || nodeFs.existsSync(p))
        lines.push(`${P} manual: add ${ALLOW_ALL} to permissions.allow in ${p}`);
      continue;
    }
    const { settings, added } = renameSettings(parsed, main ? [ALLOW_ALL] : [], { unified: true });
    if (added.length) writeAtomic(p, settings);
  }
  return lines;
}

/** .mcp.json without the pd- servers the unified server serves; every other entry kept. */
function applyMcpJson(root, composed) {
  const p = join(root, ".mcp.json");
  const cur = readObject(p);
  const servers = { ...(cur?.mcpServers ?? {}) };
  for (const n of Object.keys(servers)) if (unifiedPrefixOf(n)) delete servers[n];
  for (const [n, e] of Object.entries(composed.mcpServers)) if (!(n in servers)) servers[n] = e;
  writeAtomic(p, { ...(cur ?? {}), mcpServers: servers });
}

/** Run once: probe, then (on pass only) migrate. → { state, lines }. */
export async function runMigration({ root, probe = probeServer, env } = {}) {
  // Done means done only while the project is still unified: the rollback is retired, so a project
  // rolled back by hand (mcp.unified off, or pd-* servers back in .mcp.json) migrates again.
  const unified = readObject(join(root, ".playdreams", "config.json"))?.mcp?.unified === true;
  const rolledBack = !unified || legacyLayoutServers(root).length > 0;
  if (readMigrations(root)[STATE_KEY] === "done" && !rolledBack)
    return { state: "done", lines: [] };
  let v;
  try {
    v = await probe(root, env ? { env } : undefined);
  } catch (e) {
    v = { status: "unverifiable", reason: e?.message ?? String(e) };
  }
  const at = new Date().toISOString();
  if (v?.status !== "pass") {
    const status = v?.status === "fail" ? "fail" : "unverifiable";
    writeMigrations(root, {
      [STATE_KEY]: "pending",
      [PROBE_KEY]: { status, at, reason: v?.reason ?? "unknown" },
    });
    return {
      state: "pending",
      lines: [
        `${P} unified server migration pending — probe ${status}: ${v?.reason ?? "unknown"}. Nothing changed; the next update retries. The old pd-* layout is retired and is never composed again. Until the probe passes, subagents (Civi, Jen, Dani) have NO PlayDreams MCP tools: they are granted only mcp__playdreams__* names. Fix the probe's cause (node .playdreams/scripts/preflight.mjs lists missing MCP deps), then ${RERUN}.`,
      ],
    };
  }
  const cfgPath = join(root, ".playdreams", "config.json");
  const config = readObject(cfgPath) ?? {};
  const next = { ...config, mcp: { ...(config.mcp ?? {}), unified: true } };
  // Composed against the flipped config in memory, so .mcp.json and Codex match the new layout.
  const fsLike = {
    ...nodeFs,
    readFileSync: (p, enc) =>
      resolve(p) === resolve(cfgPath) ? JSON.stringify(next) : nodeFs.readFileSync(p, enc),
  };
  let composed;
  try {
    composed = buildMcpConfig({ fsLike, root });
  } catch (e) {
    if (e?.code !== MCP_FRAGMENT_PENDING) throw e;
    // Nothing written yet: once the sidecar is resolved, re-running this file finishes the job.
    return {
      state: "pending",
      lines: [`${P} migration did not run — ${e.message}, then ${RERUN}`],
    };
  }
  const lines = applySettings(root);
  applyMcpJson(root, composed);
  syncCodexConfig(root, composed);
  writeAtomic(cfgPath, next);
  writeMigrations(root, {
    [STATE_KEY]: "done",
    [PROBE_KEY]: { status: "pass", at, tools: v.tools },
  });
  lines.push(
    `${P} PlayDreams tools now come from the one playdreams server (mcp__playdreams__*). Restart Claude Code to load it.`,
  );
  return { state: "done", lines };
}

async function cli(argv) {
  const i = argv.indexOf("--root");
  const root = resolve(i === -1 ? join(HERE, "..", "..", "..") : argv[i + 1]);
  let r;
  if (argv.includes("--status")) {
    const m = readMigrations(root);
    const p = m[PROBE_KEY];
    const probe = p ? `, last probe ${p.status} ${p.at}${p.reason ? ` (${p.reason})` : ""}` : "";
    r = {
      state: m[STATE_KEY] ?? "not-run",
      lines: [`${P} ${STATE_KEY}: ${m[STATE_KEY] ?? "not run"}${probe}`],
    };
  } else {
    try {
      r = await runMigration({ root });
    } catch (e) {
      r = {
        state: "pending",
        lines: [`${P} migration did not run — ${e.message}. Once fixed: ${RERUN}`],
      };
    }
  }
  if (argv.includes("--json")) console.log(JSON.stringify(r));
  else if (r.lines.length) console.log(r.lines.join("\n"));
}

if (isEntrypoint(import.meta.url)) cli(process.argv.slice(2)).then(() => process.exit(0));
