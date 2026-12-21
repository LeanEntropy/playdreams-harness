// The update summary's derived lines: what was removed and why, the release notices a version
// crossing owes, which feature a new .env key serves, the project MCP servers moved to
// mcp-user.json, and the new entries at the project root. Pure over the install report plus a
// read-only fs; update-harness.mjs (frozen at its line ceiling) only prints what these return.
// The notices and env-key features are DATA (release-notices.json), never prose in this logic.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { engineOwnerOf } from "./engine-files.mjs";

export const NOTICES_REL = ".playdreams/scripts/lib/release-notices.json";
const norm = (p) => String(p).replaceAll("\\", "/");

// The fetched source's notices (they describe the version being installed), else this copy's.
export function readNotices({ fsLike = nodeFs, sourceRoot = null } = {}) {
  const tries = [];
  if (sourceRoot)
    tries.push(() => fsLike.readFileSync(nodePath.join(sourceRoot, NOTICES_REL), "utf8"));
  const here = nodePath.join(
    nodePath.dirname(fileURLToPath(import.meta.url)),
    "release-notices.json",
  );
  tries.push(() => nodeFs.readFileSync(here, "utf8"));
  for (const read of tries) {
    try {
      const j = JSON.parse(String(read()));
      if (j && typeof j === "object") return { notices: j.notices ?? [], envKeys: j.envKeys ?? {} };
    } catch {
      /* next source */
    }
  }
  return { notices: [], envKeys: {} };
}

// Numeric dotted compare ("1.40" < "1.188.0"); a missing part counts as 0. null when unparseable.
export function compareVersion(a, b) {
  const parse = (v) =>
    /^\d+(\.\d+)*$/.test(String(v ?? "")) ? String(v).split(".").map(Number) : null;
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

// Notices for every version this update crosses: from < version <= to. An unknown from-version
// crosses nothing (it would otherwise replay the whole history).
export function releaseNoticeLines(fromVersion, toVersion, notices = []) {
  const out = [];
  for (const n of notices) {
    if (!n?.version || !n?.text) continue;
    if (compareVersion(fromVersion, n.version) === -1 && compareVersion(n.version, toVersion) <= 0)
      out.push(`[update] notice (v${n.version}): ${n.text}`);
  }
  return out;
}

// The headline's removal clause, named: "removed 514 (engines: unity, web — not the selected engine)".
export function removalClause(report, engine = null, { seedEngineTag } = {}) {
  const foreign = (report?.engineForeignRemoved ?? []).map(norm);
  const retired = report?.removed ?? [];
  const total = foreign.length + retired.length;
  if (!total) return "removed 0";
  const owners = [
    ...new Set(foreign.map((p) => engineOwnerOf(p, { seedEngineTag }) ?? "other-engine")),
  ].sort();
  const parts = [];
  if (foreign.length) {
    const why = engine ? `not the selected engine (${engine})` : "not the selected engine";
    const lead = retired.length ? `${foreign.length} from ` : "";
    parts.push(`${lead}engines: ${owners.join(", ")} — ${why}`);
  }
  if (retired.length) parts.push(`${retired.length} retired by this release`);
  return `removed ${total} (${parts.join("; ")})`;
}

// New .env keys, each with the feature that needs it when release-notices.json names one.
export function envKeyLine(appended = [], envKeys = {}) {
  if (!appended.length) return null;
  const named = appended.map((k) => (envKeys[k] ? `${k} (${envKeys[k]})` : k));
  return `[update] added ${appended.length} new config key(s) to .env — configure: ${named.join(", ")}`;
}

// The mcp-user.json migration (install-into planUserMcpMove), counted.
export function mcpMovedLines(moved = []) {
  const servers = moved.flatMap((m) => m.servers ?? []);
  if (!servers.length) return [];
  const files = [...new Set(moved.map((m) => m.file))].join(", ");
  return [
    `[update] moved ${servers.length} project MCP server(s) to .playdreams/mcp-user.json (yours; mcp-build composes it last): ${servers.join(", ")} — from ${files}; upstream ${files} adopted`,
  ];
}

// The names at the project root right now (a Set; empty when unreadable).
export function rootEntries(cwd, fsLike = nodeFs) {
  try {
    return new Set(fsLike.readdirSync(cwd).map(String));
  } catch {
    return new Set();
  }
}

// Root entries this update creates. `paths` = project-relative files the update writes (dry run:
// the plan; real run: what it wrote). A root dir lists up to three of the files written into it.
export function newRootLine(before, paths = []) {
  const byTop = new Map();
  for (const raw of paths) {
    const p = norm(raw);
    if (p.endsWith(".harness-new")) continue;
    const [top, ...rest] = p.split("/");
    if (!top || before.has(top)) continue;
    if (!byTop.has(top)) byTop.set(top, []);
    if (rest.length) byTop.get(top).push(rest.join("/"));
  }
  if (!byTop.size) return null;
  const named = [...byTop]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([top, inner]) => {
      if (!inner.length) return top;
      const more = inner.length > 3 ? `, +${inner.length - 3} more` : "";
      return `${top}/ (${inner.slice(0, 3).join(", ")}${more})`;
    });
  return `[update] new at the project root: ${named.join(", ")}`;
}

// Root entries that appeared since `before` and were not already announced (the post-update
// steps write some, e.g. .codex/config.toml from mcp-build). Lists a new dir's files, max three.
export function rootAddedSince(cwd, before, { announced = new Set(), fsLike = nodeFs } = {}) {
  const paths = [];
  for (const name of rootEntries(cwd, fsLike)) {
    if (before.has(name) || announced.has(name)) continue;
    let inner = [];
    try {
      if (fsLike.statSync(nodePath.join(cwd, name)).isDirectory())
        inner = fsLike.readdirSync(nodePath.join(cwd, name)).map(String).sort();
    } catch {
      /* unreadable — name the entry alone */
    }
    if (inner.length) for (const f of inner) paths.push(`${name}/${f}`);
    else paths.push(name);
  }
  return newRootLine(before, paths);
}
