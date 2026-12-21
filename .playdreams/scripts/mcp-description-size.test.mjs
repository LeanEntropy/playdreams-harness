// @policy-test
// MCP SERVER DESCRIPTIONS STAY SHORT. `mcpServers.*.description` is copied into every composed
// .mcp.json; it is developer prose, never sent to the model, and grew to ~3 KB per server with
// install history that went stale. Cap: 400 bytes — one or two sentences plus the doc path. The
// detail lives in that doc. Sources: mcp-base.json, engines/*/mcp.json,
// engines/*/editor-bridges/*.json and profiles/*/mcp.json (mcp-build.mjs composes from these).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { repoRoot } from "./paths.mjs";

export const MAX_DESCRIPTION_BYTES = 400;

const subdirs = (dir) =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()) : [];
const jsonIn = (dir) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => join(dir, f))
    : [];

/** Every MCP server source file mcp-build.mjs composes from, under `root`. */
export function mcpSourceFiles(root) {
  const pd = join(root, ".playdreams");
  const files = [join(pd, "mcp-base.json")];
  for (const e of subdirs(join(pd, "engines"))) {
    files.push(join(pd, "engines", e.name, "mcp.json"));
    files.push(...jsonIn(join(pd, "engines", e.name, "editor-bridges")));
  }
  files.push(...jsonIn(join(pd, "editor-bridges")));
  for (const e of subdirs(join(pd, "profiles")))
    files.push(join(pd, "profiles", e.name, "mcp.json"));
  return files.filter((f) => existsSync(f));
}

/** `[{ file, server, bytes }]` for every description over the cap. */
export function oversizedDescriptions(files, max = MAX_DESCRIPTION_BYTES) {
  const out = [];
  for (const file of files) {
    const servers = JSON.parse(readFileSync(file, "utf8")).mcpServers ?? {};
    for (const [server, s] of Object.entries(servers)) {
      const bytes = Buffer.byteLength(s?.description ?? "", "utf8");
      if (bytes > max) out.push({ file, server, bytes });
    }
  }
  return out;
}

const report = (hits) => hits.map((h) => `${h.file} ${h.server}: ${h.bytes} B`).join("\n");

test("a 401-byte description fails, naming the file and the server", () => {
  const root = makeTempDir("mcp-desc-");
  try {
    const bridges = join(root, ".playdreams", "engines", "godot", "editor-bridges");
    mkdirSync(bridges, { recursive: true });
    writeFileSync(
      join(root, ".playdreams", "mcp-base.json"),
      JSON.stringify({ mcpServers: { ok: { description: "x".repeat(400) } } }),
    );
    writeFileSync(
      join(bridges, "big.json"),
      JSON.stringify({ mcpServers: { "too-long": { description: "y".repeat(401) } } }),
    );
    const hits = oversizedDescriptions(mcpSourceFiles(root));
    assert.equal(hits.length, 1, report(hits));
    assert.equal(hits[0].server, "too-long");
    assert.equal(hits[0].bytes, 401);
    assert.match(report(hits), /editor-bridges[\\/]big\.json too-long: 401 B/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("every real MCP server description is at most 400 bytes", () => {
  const files = mcpSourceFiles(repoRoot(import.meta.url));
  assert.ok(
    files.some((f) => f.endsWith("mcp-base.json")),
    "mcp-base.json found",
  );
  assert.ok(
    files.some((f) => /editor-bridges/.test(f)),
    "an editor-bridge adapter found",
  );
  assert.ok(
    files.some((f) => /profiles/.test(f)),
    "a profile fragment found",
  );
  const hits = oversizedDescriptions(files);
  assert.deepEqual(
    hits,
    [],
    `descriptions over ${MAX_DESCRIPTION_BYTES} B (move the prose to the server's doc):\n${report(hits)}`,
  );
});
