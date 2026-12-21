// Names-only diagnostics over one resolveEnv() result: which layer each key came from (env-sync
// --explain), whether each key set in BOTH the project files and the publisher file has the same
// value (--verify-publisher; the booleans were computed inside the resolver), the session-banner
// lines, and checkEnv's publisher status. Never a value, a prefix of one, or its length.
import { absent, report, unverifiable, verdict } from "../verdict.mjs";
import { ALIASES, classOf } from "./env-keys.mjs";
import { EnvConfigError, resolveEnv } from "./env-layers.mjs";
import { resolvePdKey } from "./pd-key-resolve.mjs";

const UNIT = "duplicated key(s)";

export function explainRows(result) {
  const files = result.layers.filter((l) => l.name !== "os");
  const declared = new Set(files.flatMap((l) => l.keys));
  const dup = new Set(result.duplicates.map((d) => d.key));
  const oldNames = {};
  for (const [old, canon] of Object.entries(ALIASES))
    if (declared.has(old) || result.sources[old])
      oldNames[canon] = [...(oldNames[canon] ?? []), old];
  return Object.keys(result.sources)
    .filter((k) => !Object.hasOwn(ALIASES, k) && (classOf(k) !== "unclassified" || declared.has(k)))
    .sort()
    .map((key) => {
      const source = result.sources[key];
      const alsoIn = files
        .filter((l) => l.name !== source && l.keys.includes(key))
        .map((l) => l.name);
      const cls = classOf(key);
      const inPublisher = source === "publisher" || alsoIn.includes("publisher");
      const flags = [];
      if (dup.has(key)) flags.push("DUPLICATE");
      if (inPublisher && cls === "project") flags.push("IN-PUBLISHER-BUT-PROJECT-CLASS");
      if (inPublisher && cls === "machine") flags.push("MACHINE-KEY-IN-PUBLISHER");
      for (const old of oldNames[key] ?? []) flags.push(`DEPRECATED(${old})`);
      if (cls === "unclassified") flags.push("UNCLASSIFIED");
      return { key, source, alsoIn, cls, flags };
    });
}

export function renderExplain(result, rows, { json = false, root = "." } = {}) {
  const layers = result.layers.map(({ name, path, present, keys }) => ({
    name,
    path,
    present,
    keyCount: keys.length,
  }));
  if (json)
    return JSON.stringify(
      { root, publisherFile: result.publisherFile, layers, rows, notes: result.warnings },
      null,
      2,
    );
  const out = [`[env] root: ${root}`, "[env] layers, highest first:"];
  for (const l of layers)
    out.push(
      l.name === "os"
        ? "  os                   (process environment)"
        : `  ${l.name.padEnd(20)} ${l.present ? "present" : "absent "}  ${String(l.keyCount).padStart(3)} key(s)  ${l.path}`,
    );
  if (!result.publisherFile)
    out.push("  publisher            (unset — no PUBLISHER_ENV_FILE in the project's files)");
  out.push(...result.warnings, "");
  const cols = [
    ["KEY", (r) => r.key],
    ["SOURCE", (r) => r.source],
    ["ALSO SET IN", (r) => r.alsoIn.join(",") || "-"],
    ["CLASS", (r) => r.cls],
    ["FLAGS", (r) => r.flags.join(" ")],
  ];
  const w = cols.map(([h, f]) => Math.max(h.length, ...rows.map((r) => f(r).length)));
  const line = (cells) =>
    cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(w[i]))).join("  ");
  out.push(line(cols.map(([h]) => h)), ...rows.map((r) => line(cols.map(([, f]) => f(r)))));
  return out.join("\n");
}

export function renderVerify(result) {
  if (!result.publisherFile)
    return {
      text: "",
      v: absent("PUBLISHER_ENV_FILE is not declared in this project's files — nothing to verify", {
        unit: UNIT,
      }),
    };
  const d = result.duplicates;
  if (!d.length)
    return {
      text: "",
      v: unverifiable(
        "no key is set in both the project files and the publisher file — nothing to compare",
        { unit: UNIT },
      ),
    };
  const text = d
    .map(
      (x) =>
        `${x.key.padEnd(36)} ${x.match ? "MATCH" : "DIFFERS — keep it in .env until you decide"}`,
    )
    .join("\n");
  const differs = d.filter((x) => !x.match).length;
  const v = differs
    ? verdict({
        status: "fail",
        checked: d.length - differs,
        of: d.length,
        unit: UNIT,
        reason: `${differs} duplicated key(s) differ`,
      })
    : verdict({ status: "pass", checked: d.length, of: d.length, unit: UNIT });
  return { text, v };
}

export function runExplain({
  root = process.cwd(),
  json = false,
  verify = false,
  out = (s) => process.stdout.write(`${s}\n`),
} = {}) {
  const tool = verify ? "env-sync --verify-publisher" : "env-sync --explain";
  let result;
  try {
    result = resolveEnv({ root });
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    const unit = "publisher file(s)";
    return report(
      tool,
      e.status === "absent"
        ? absent(e.message, { unit })
        : verdict({ status: "fail", reason: e.message, unit }),
    );
  }
  if (!verify) {
    out(renderExplain(result, explainRows(result), { json, root }));
    return 0;
  }
  const { text, v } = renderVerify(result);
  if (text) out(text);
  return report(tool, v);
}

// Real fs on purpose: checkEnv's injected fsLike fakes do not model the publisher layer.
export function publisherStatus(root) {
  try {
    const r = resolveEnv({ root, warn: () => {} });
    const deprecated = Object.keys(ALIASES).filter((old) =>
      r.layers.some((l) => l.name !== "os" && l.keys.includes(old)),
    );
    return {
      status: r.publisherFile ? "ok" : "unset",
      path: r.publisherFile,
      duplicates: r.duplicates.map((d) => d.key),
      deprecated,
    };
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    return {
      status: "error",
      path: e.path,
      code: e.code,
      message: e.message,
      duplicates: [],
      deprecated: [],
    };
  }
}

// PD key presence for the banner nudge: one resolvePdKey call, no network. Under the test runner a
// caller that names no key file gets nothing, so a suite never reads the real user key file.
export function pdKeyStatus({ root, osEnv = process.env, keyFile } = {}) {
  const underTest = !!(process.env.NODE_TEST_CONTEXT || process.env.PLAYDREAMS_TEST_CHILD);
  if (!keyFile && underTest && !osEnv.PLAYDREAMS_MCP_TOKEN_FILE) return undefined;
  try {
    return { present: !!resolvePdKey({ root, osEnv, ...(keyFile ? { keyFile } : {}) }).key };
  } catch {
    return undefined;
  }
}

export function envBannerLines({ newKeys = [], publisher, pdKey, pdGdk } = {}) {
  const lines = [];
  if (pdKey && !pdKey.present)
    lines.push(
      "[pd-key] no PD key — run: node .playdreams/scripts/pd-key.mjs connect",
    );
  if (pdGdk === "pending")
    lines.push(
      "[mcp-rename] design-knowledge migration pending — run: node .playdreams/scripts/pd-key.mjs ensure",
    );
  if (publisher?.status === "error")
    lines.push(
      `[env] PUBLISHER_ENV_FILE ${publisher.code}: ${publisher.message} — config-reading tools refuse to run until this is fixed (node .playdreams/scripts/env-sync.mjs --explain)`,
    );
  if (publisher?.duplicates?.length)
    lines.push(
      `[env] set in BOTH .env and the publisher file: ${publisher.duplicates.join(", ")} — run env-sync --verify-publisher, then remove them from .env`,
    );
  if (publisher?.deprecated?.length)
    lines.push(
      `[env] deprecated key names in use: ${publisher.deprecated.join(", ")} — rename them (env-sync --explain shows where)`,
    );
  if (newKeys.length)
    lines.push(
      `[env] ${newKeys.length} new config key(s) available in .env.example — run: node .playdreams/scripts/env-sync.mjs --apply to add them to .env (${newKeys.join(", ")})`,
    );
  return lines;
}
