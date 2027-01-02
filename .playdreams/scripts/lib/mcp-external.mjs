// mcp-external — the project-owned external tool tree: which packages live there, the fresh-install
// seed, the npm runner, launch records and how an active .mcp.json entry is classified.
// The migration that moves an existing project here is lib/mcp-external-migrate.mjs.
//
// OWNERSHIP. `.playdreams/mcp-servers/` stays harness-owned (its own servers + sdk, tsx,
// web-tree-sitter). `.playdreams/mcp-external/` is the PROJECT's: harness updates never write it.
// It is deliberately NOT in template-manifest.json's managed files; install() seeds it from the
// source checkout only when the project has none (seedExternal), so a harness update cannot
// overwrite a version the user chose — not even with --adopt-all.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { installedAdapters } from "./editor-bridge.mjs";
import { spawnSyncCmd } from "./env-child.mjs";
import { EXTERNAL_DIR, LEGACY_DIR } from "./local-pkg.mjs";
import { TOOL_CURRENCY_DIR } from "./update-lock.mjs";

export { EXTERNAL_DIR, LEGACY_DIR };

// Editor bridges installed into this tree come from their adapter data (lib/editor-bridge.mjs).
const bridgeAdapters = installedAdapters().filter((a) => a.tool?.tree === EXTERNAL_DIR);

/** The external packages, the bin each launches by, and the .mcp.json server that runs it. */
export const EXTERNAL = [
  { pkg: "@upstash/context7-mcp", bin: "context7-mcp", server: "context7" },
  { pkg: "figma-developer-mcp", bin: "figma-developer-mcp", server: "framelink-figma" },
  ...bridgeAdapters.map((a) => ({ pkg: a.tool.pkg, bin: a.tool.bin, server: a.server })),
  { pkg: "unity-mcp-cli", bin: "unity-mcp-cli", server: null },
];
export const EXTERNAL_PKGS = EXTERNAL.map((e) => e.pkg);

// The launch forms the harness shipped before the split, per server (command + args + env). An
// active entry equal to one of these is stock legacy; one equal to neither this nor the --pkg form
// is the user's customization and is never rewritten.
const SHIM = ".playdreams/scripts/mcp-env-launch.mjs";
const OLD = `${LEGACY_DIR}/node_modules`;
export const LEGACY_ENTRIES = {
  context7: { args: [`${OLD}/@upstash/context7-mcp/dist/index.js`] },
  "framelink-figma": {
    args: [
      SHIM,
      "--map",
      "FIGMA_API_KEY=FIGMA_PAT",
      "--",
      "node",
      `${OLD}/figma-developer-mcp/dist/bin.js`,
      "--stdio",
    ],
  },
  ...Object.fromEntries(
    bridgeAdapters
      .filter((a) => Array.isArray(a.legacyEntry?.args))
      .map((a) => [
        a.server,
        { args: a.legacyEntry.args, ...(a.legacyEntry.env ? { env: a.legacyEntry.env } : {}) },
      ]),
  ),
};

export const LAUNCH_DIR = `${TOOL_CURRENCY_DIR}/launches`;
const slug = (pkg) => String(pkg).replace(/[^A-Za-z0-9._-]+/g, "_");
export const launchRecordPath = (root, pkg) => nodePath.join(root, LAUNCH_DIR, `${slug(pkg)}.json`);

export const readJson = (fs, p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
};
export function writeJson(fs, p, data) {
  fs.mkdirSync(nodePath.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, p);
}

/** Record that a launcher started `pkg` from `from` (one file per package: launchers race). */
export function recordLaunch(
  root,
  { pkg, version, from, tree },
  { fs = nodeFs, now = Date.now() } = {},
) {
  writeJson(fs, launchRecordPath(root, pkg), {
    pkg,
    version,
    from,
    tree,
    at: new Date(now).toISOString(),
  });
}
export const readLaunch = (root, pkg, { fs = nodeFs } = {}) =>
  readJson(fs, launchRecordPath(root, pkg));

/**
 * The fresh-install seed: copy the source checkout's VERSIONLESS mcp-external package.json (no
 * lockfile ships; `tool-currency.mjs install` records what the project resolves to) and write a
 * fresh active.json — only when the project has no mcp-external/package.json. Never overwrites.
 * Returns the paths written ([] when the project already owns a tree or the source has none).
 */
export function seedExternal({ fsLike = nodeFs, sourceRoot, targetRoot, dryRun = false }) {
  const dst = nodePath.join(targetRoot, EXTERNAL_DIR);
  const src = nodePath.join(sourceRoot, EXTERNAL_DIR);
  if (fsLike.existsSync(nodePath.join(dst, "package.json"))) return [];
  if (!fsLike.existsSync(nodePath.join(src, "package.json"))) return [];
  const out = [];
  for (const f of ["package.json"]) {
    const s = nodePath.join(src, f);
    if (!fsLike.existsSync(s)) continue;
    if (!dryRun) {
      fsLike.mkdirSync(dst, { recursive: true });
      fsLike.writeFileSync(nodePath.join(dst, f), fsLike.readFileSync(s));
    }
    out.push(`${EXTERNAL_DIR}/${f}`);
  }
  if (!fsLike.existsSync(nodePath.join(dst, "active.json"))) {
    if (!dryRun)
      fsLike.writeFileSync(
        nodePath.join(dst, "active.json"),
        `${JSON.stringify({ schema: 1, tree: "." }, null, 2)}\n`,
      );
    out.push(`${EXTERNAL_DIR}/active.json`);
  }
  return out;
}

/** The default npm runner: `npm <args>` in `cwd`, through env-child (npm.cmd-safe on Windows). */
export function runNpm(args, { cwd, env, timeout = 600_000 } = {}) {
  const r = spawnSyncCmd("npm", args, {
    cwd,
    encoding: "utf8",
    timeout,
    ...(env ? { env } : {}),
  });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? r.error.message : ""}`;
  return { ok: r.status === 0 && !r.error, status: r.status, output: output.slice(-2000) };
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Index of `--pkg` naming `pkg` (bare or `pkg:bin`) in an args list, or -1. */
export function pkgArgIndex(args, pkg) {
  const a = Array.isArray(args) ? args : [];
  for (let i = 0; i < a.length - 1; i++)
    if (a[i] === "--pkg" && (a[i + 1] === pkg || String(a[i + 1]).startsWith(`${pkg}:`))) return i;
  return -1;
}

/**
 * How the active .mcp.json launches each external server:
 *   adopted     the --pkg form for its package (resolves through mcp-external)
 *   legacy      exactly the stock pre-split form (the old mcp-servers path)
 *   customized  anything else — the user's own; never rewritten, reported
 *   absent      not configured
 * `usesLegacyTree` marks a customized entry that still points into mcp-servers/node_modules.
 */
export function classifyMcpEntries(mcpJson) {
  const servers = mcpJson?.mcpServers ?? {};
  const out = {};
  for (const { pkg, server } of EXTERNAL) {
    if (!server) continue;
    const e = servers[server];
    if (!e) {
      out[server] = { pkg, kind: "absent" };
      continue;
    }
    const legacy = LEGACY_ENTRIES[server];
    const isNode = e.command === "node";
    let kind = "customized";
    if (isNode && pkgArgIndex(e.args, pkg) >= 0) kind = "adopted";
    else if (
      isNode &&
      legacy &&
      same(e.args, legacy.args) &&
      same(e.env ?? null, legacy.env ?? null)
    )
      kind = "legacy";
    const usesLegacyTree =
      kind !== "adopted" &&
      (e.args ?? []).some((a) => String(a).replaceAll("\\", "/").includes(`${OLD}/${pkg}/`));
    out[server] = { pkg, kind, usesLegacyTree };
  }
  return out;
}
