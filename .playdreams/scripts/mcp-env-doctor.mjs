import "./lib/script-run.mjs";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "./lib/env-child.mjs";
import { planSync, removalCommands } from "./lib/mcp-sync-policy.mjs";
import { parseArgs, readDotEnv } from "./mcp-env-launch.mjs";
import { helperTokenVar } from "./mcp-headers.mjs";

export { planSync };

// MCP-env doctor. Report + a SCOPED, one-time OS-env sync for the ${VAR}s an MCP client cannot
// resolve any other way — the residual of the mcp-env-launch shim.
//
// WHY: an MCP client expands `${VAR}` in .mcp.json ONLY from a REAL OS env var, never from `.env`.
// stdio servers close that gap by launching through mcp-env-launch.mjs (which reads `.env`), but an
// HTTP server has NO process to wrap — its `Authorization: Bearer ${TOKEN}` header is client-resolved,
// so the shim can't reach it. pd-asset-bank + pd-code-templates are the two HTTP servers left in that gap.
//
// `setx` is machine-global, so --fix persists ONLY the two allowlisted publisher HTTP tokens and
// refuses everything else (lib/mcp-sync-policy.mjs). SECRET SAFETY: never prints a value in any mode;
// the value goes only to setx or a --profile FILE (Unix prints placeholder `export` lines).

const isBlank = (v) => v === undefined || v === null || v === "";
const DOCTOR_CMD = "node .playdreams/scripts/mcp-env-doctor.mjs";

// Extract the config vars a single server declares, tagged by how they are delivered:
//  - a var named as SRC inside a `mcp-env-launch.mjs --map DEST=SRC` invocation → `stdio-shim`.
//  - the var an `mcp-headers.mjs --token VAR` headersHelper serves → `http-helper` (reads the files).
//  - a `${VAR}` anywhere in env / headers / (non-map) args → `http` (the client resolves it, OS-only).
export function serverVars(name, server = {}) {
  const out = [];
  const args = server.args ?? [];
  const shimIdx = args.findIndex((a) => /mcp-env-launch\.mjs$/.test(String(a)));
  if (shimIdx !== -1) {
    try {
      const { maps } = parseArgs(args.slice(shimIdx + 1));
      for (const { src } of maps) out.push({ name: src, server: name, transport: "stdio-shim" });
    } catch {
      /* malformed shim invocation — extract no shim vars rather than guess */
    }
  }
  const helped = helperTokenVar(server);
  if (helped) out.push({ name: helped, server: name, transport: "http-helper" });
  // The shim's --map pairs are literal DEST=SRC (no ${}), so this scan never double-counts them.
  const blob = JSON.stringify({ env: server.env, headers: server.headers, args });
  for (const m of blob.matchAll(/\$\{([A-Z0-9_]+)\}/g))
    if (m[1] !== helped) out.push({ name: m[1], server: name, transport: "http" });
  return out;
}

// Deduped, sorted classification. A var shim-delivered ANYWHERE is labelled stdio-shim — the
// multi-project-safe framing (never a sync candidate), independent of a stray ${} elsewhere.
export function classifyMcpVars(mcpJson = {}) {
  const occ = new Map();
  for (const [name, server] of Object.entries(mcpJson.mcpServers ?? {})) {
    for (const { name: v, transport } of serverVars(name, server)) {
      const cur = occ.get(v) ?? { servers: new Set(), shim: false, helper: false, plain: false };
      cur.servers.add(name);
      if (transport === "stdio-shim") cur.shim = true;
      else if (transport === "http-helper") cur.helper = true;
      else cur.plain = true;
      occ.set(v, cur);
    }
  }
  return [...occ.entries()]
    .map(([name, o]) => ({
      name,
      servers: [...o.servers].sort(),
      transport: o.shim ? "stdio-shim" : o.helper && !o.plain ? "http-helper" : "http",
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Per-var verdict. Presence booleans only — never a value.
export function verdictFor(v, { inDotEnv, inOsEnv }) {
  if (v.transport === "stdio-shim") {
    // Shim resolves LOCAL .env WINS (stdio-only): check .env FIRST — a per-project value beats a
    // global OS env var. The http tokens below have no process to shim, so they stay OS-env-only.
    if (inDotEnv) return "OK (from .env, per-project — wins over OS env)";
    if (inOsEnv) return "OK (from OS env — global fallback; a project .env value overrides)";
    return "MISSING (add to .env)";
  }
  if (v.transport === "http-helper") {
    if (inDotEnv) return "OK (from .env/publisher via headersHelper — wins over OS env)";
    if (inOsEnv) return "OK (from OS env — static-header fallback; a .env value overrides)";
    return "MISSING (add to .env)";
  }
  if (inOsEnv) return "OK (in OS env)";
  if (inDotEnv) return "NEEDS SYNC (in .env, not OS env → run the doctor)";
  return "MISSING (add to .env)";
}

// Report rows: presence via the loaded envs, NEVER the value.
export function mcpEnvRows(classified, dotEnv = {}, osEnv = {}) {
  return classified.map((v) => {
    const inDotEnv = !isBlank(dotEnv[v.name]);
    const inOsEnv = !isBlank(osEnv[v.name]);
    return { ...v, inDotEnv, inOsEnv, verdict: verdictFor(v, { inDotEnv, inOsEnv }) };
  });
}

export function readMcpJson(root, readFn = readFileSync) {
  try {
    return JSON.parse(readFn(join(root, ".mcp.json"), "utf8"));
  } catch {
    return { mcpServers: {} };
  }
}

// Render the "MCP env resolution" section — shared verbatim by preflight and the doctor.
export function renderReport(rows) {
  const lines = [`MCP env resolution — \${VAR} in .mcp.json resolves from OS env only:`];
  if (!rows.length) {
    lines.push(`  (no \${VAR} or shim --map vars in .mcp.json)`);
    return lines;
  }
  const cols = [
    ["VAR", (r) => r.name],
    ["SERVER(S)", (r) => r.servers.join(",")],
    ["TRANSPORT", (r) => r.transport],
    [".env", (r) => (r.inDotEnv ? "yes" : "no")],
    ["OS-env", (r) => (r.inOsEnv ? "yes" : "no")],
    ["VERDICT", (r) => r.verdict],
  ];
  const widths = cols.map(([h, f]) => Math.max(h.length, ...rows.map((r) => f(r).length)));
  const fmt = (cells) =>
    `  ${cells.map((c, i) => (i === cols.length - 1 ? c : c.padEnd(widths[i]))).join("  ")}`;
  lines.push(fmt(cols.map(([h]) => h)));
  for (const r of rows) lines.push(fmt(cols.map(([, f]) => f(r))));
  if (rows.some((r) => r.verdict.startsWith("NEEDS SYNC")))
    lines.push(
      `  → run  ${DOCTOR_CMD} --fix   to persist the allowlisted HTTP token(s) to the OS env (restart after)`,
    );
  return lines;
}

// Read + classify + render in one call, for preflight's read-only section.
export function mcpEnvSection(root, opts = {}) {
  const mcp = opts.mcpJson ?? readMcpJson(root, opts.readFn);
  const dotEnv = opts.dotEnv ?? readDotEnv(root);
  const osEnv = opts.osEnv ?? process.env;
  const rows = mcpEnvRows(classifyMcpVars(mcp), dotEnv, osEnv);
  return { rows, lines: renderReport(rows) };
}

export function parseDoctorArgs(argv) {
  const flags = { fix: false, force: false, checkDrift: false, profile: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--fix") flags.fix = true;
    else if (a === "--force") flags.force = true;
    else if (a === "--check-drift") flags.checkDrift = true;
    else if (a === "--dry-run") flags.fix = false;
    else if (a === "--profile") flags.profile = argv[++i] ?? null;
    else throw new Error(`unknown flag "${a}"`);
  }
  return flags;
}

const shellQuote = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;

function defaultSetx(osEnv) {
  const bin = join(osEnv.SystemRoot || "C:\\Windows", "System32", "setx.exe");
  return ({ name, value }) => {
    const r = spawnSync(bin, [name, value], { encoding: "utf8", windowsHide: true });
    // setx never echoes the value; its errors are value-free ("ERROR: Invalid syntax.").
    return {
      ok: r.status === 0,
      error: r.status === 0 ? null : r.stderr?.trim() || `exit ${r.status}`,
    };
  };
}

function undoLines(w, names, platform) {
  if (platform === "win32")
    w(
      "[mcp-env-doctor] Restart Claude Code for these to take effect (MCP config loads at startup).",
    );
  w("[mcp-env-doctor] To undo later:");
  for (const c of removalCommands(names, platform)) w(`  ${c}`);
  w(
    "[mcp-env-doctor] To rotate: update the value in .env (or in the publisher file, if this project declares one), then re-run with --fix --force.",
  );
}

// The doctor. Pure decisions above; the ONLY impure edges (setx spawn, profile append) are injected
// so tests stay hermetic. Writes to `out`; NEVER writes a secret value there.
export function runDoctor({
  root,
  argv = [],
  osEnv = process.env,
  platform = process.platform,
  out = process.stdout,
  runSetx,
  appendProfile,
  mcpJson,
  dotEnv,
} = {}) {
  const w = (s) => out.write(`${s}\n`);
  let flags;
  try {
    flags = parseDoctorArgs(argv);
  } catch (e) {
    w(`[mcp-env-doctor] ${e.message}`);
    return { ok: false };
  }
  const de = dotEnv ?? readDotEnv(root);
  const classified = classifyMcpVars(mcpJson ?? readMcpJson(root));
  const plan = planSync(classified, de, osEnv);

  // Always lead with the read-only resolution table.
  for (const line of renderReport(mcpEnvRows(classified, de, osEnv))) w(line);
  w("");
  if (plan.skippedShim.length)
    w(
      `[mcp-env-doctor] ${plan.skippedShim.join(", ")} are the shim's to deliver from each project's .env — the doctor never pushes them to the global OS env, so it can't collide across projects. (A global OS env var of the same name is only a fallback; each project's own .env value overrides it per-project.)`,
    );
  const helped = plan.skippedHelper.join(", ");
  if (helped) w(`[mcp-env-doctor] ${helped}: headersHelper reads .env — no OS sync.`);
  for (const r of plan.refused) w(`[mcp-env-doctor] ${r.reason}`);

  if (flags.checkDrift) {
    if (!plan.collisions.length)
      w("[mcp-env-doctor] no drift: every synced OS var still matches .env.");
    else
      for (const c of plan.collisions)
        w(
          `[mcp-env-doctor] DRIFT: ${c.name} — OS env value differs from .env (re-run --fix --force to re-sync).`,
        );
    return { ok: true, drift: plan.collisions.map((c) => c.name) };
  }

  for (const m of plan.missing)
    w(
      `[mcp-env-doctor] ${m}: not in .env and not in OS env — add it to .env first (nothing to sync).`,
    );

  if (!flags.force)
    for (const c of plan.collisions)
      w(
        `[mcp-env-doctor] ${c.name}: already set in OS env with a DIFFERENT value — skipped. Re-run with --force to overwrite (global; check other projects first).`,
      );

  const targets = flags.force ? [...plan.sync, ...plan.collisions] : plan.sync;
  const names = targets.map((t) => t.name);
  if (!targets.length) {
    w("[mcp-env-doctor] nothing to sync — all HTTP tokens already resolve from OS env.");
    return { ok: true, synced: [] };
  }

  if (!flags.fix) {
    w("[mcp-env-doctor] DRY RUN — would sync these HTTP token(s) to OS env (no changes made):");
    for (const t of targets) w(`  ${t.name}  →  ${t.servers.join(",")}`);
    w("[mcp-env-doctor] run again with --fix to apply.");
    return { ok: true, planned: names };
  }

  if (platform === "win32") {
    const setx = runSetx ?? defaultSetx(osEnv);
    const synced = [];
    for (const t of targets) {
      const res = setx({ name: t.name, value: de[t.name] });
      if (res.ok) {
        w(`[V] synced ${t.name} → OS env (setx; affects NEW processes only)`);
        synced.push(t.name);
      } else w(`[X] setx ${t.name} failed: ${res.error ?? "unknown error"}`);
    }
    if (synced.length) undoLines(w, synced, platform);
    return { ok: true, synced };
  }

  // macOS / Linux: no machine-global setx. Placeholder lines to stdout (never the value); the real
  // export lines go only to a --profile FILE.
  w(
    "[mcp-env-doctor] No machine-global setx on this platform. Add these to your shell environment:",
  );
  for (const t of targets) w(`  export ${t.name}=…    # value is in .env (${t.servers.join(",")})`);
  undoLines(w, names, platform);
  if (flags.profile) {
    const append = appendProfile ?? ((line) => appendFileSync(flags.profile, `${line}\n`));
    for (const t of targets) append(`export ${t.name}=${shellQuote(de[t.name])}`);
    w(
      `[mcp-env-doctor] Appended ${names.join(", ")} to ${flags.profile}. Restart Claude Code (and source the profile) for these to take effect.`,
    );
  } else {
    w(
      "[mcp-env-doctor] Re-run with --profile <path> to append the real export lines to a profile file (never blind-appended).",
    );
  }
  return { ok: true, exported: names };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  runDoctor({ root, argv: process.argv.slice(2) });
  const { hookMatcherLines } = await import("./lib/mcp-hook-matchers.mjs");
  for (const l of await hookMatcherLines(root)) console.log(l);
}
