// @policy-exempt: unit test of the unity-mcp-cli resolver
// unity-mcp-cli has ONE resolver: lib/local-pkg.mjs in the project-owned .playdreams/mcp-external
// tree, run as `process.execPath <entry>`. PATH is the labelled fallback inside client.mjs's
// spawnCli and nowhere else; the gate's cache key is the installation identity.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cliIdentity, cliVersion, resolveCli } from "./client.mjs";
import { isCacheFresh } from "./gate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PD = resolve(HERE, "..", "..", "..");

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".mjs") && !e.name.endsWith(".test.mjs")) out.push(p);
  }
  return out;
}
// A code line that names the CLI as a string — a command literal or a command line.
const NAMES_CLI = /(['"`])unity-mcp-cli(?:\1|\s)/;
const isComment = (l) => /^\s*(\/\/|\*|\/\*)/.test(l);
// Files that name it as DATA (a registry id, a package name), never as a command.
const DATA = new Set([
  "scripts/tool-registry.mjs",
  "scripts/lib/mcp-external.mjs",
  "scripts/lib/mcp-external-snapshot.mjs",
  "scripts/tool-detect.mjs",
  "scripts/lib/tool-plan.mjs", // the paired CLI's registry id
  "scripts/lib/tool-apply-unity.mjs", // the paired CLI's registry id (runs it via its resolved entry)
  "scripts/lib/tool-apply-fixtures.mjs", // fixture package names
  "scripts/tool-currency.mjs", // the paired CLI's registry id (plan unity-plugin's CLI half)
]);

test("GREP: no bare `unity-mcp-cli` spawn anywhere outside the resolver's labelled PATH fallback", () => {
  const offenders = [];
  for (const f of ["scripts", "hooks", "engines"].flatMap((d) => walk(join(PD, d)))) {
    const rel = relative(PD, f).replaceAll("\\", "/");
    if (DATA.has(rel)) continue;
    readFileSync(f, "utf8").split(/\r?\n/).forEach((line, i) => {
      if (isComment(line) || !NAMES_CLI.test(line)) return;
      const allowed =
        rel === "engines/unity/mcp-wrap/cli-resolve.mjs" &&
        /^const (CLI_PKG|PATH_FALLBACK) = 'unity-mcp-cli';$/.test(line.trim());
      // A log line that only DESCRIBES a would-be command is not a spawn.
      const describes = /\blog\(|WOULD:|stderr\.write\(/.test(line);
      if (!allowed && !describes) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], "spawn the CLI through client.mjs spawnCli(), never by name");
  const client = readFileSync(join(HERE, "cli-resolve.mjs"), "utf8");
  const uses = client.split(/\r?\n/).filter((l) => !isComment(l) && l.includes("PATH_FALLBACK"));
  assert.equal(uses.length, 2, "PATH_FALLBACK: declared once, used once (inside spawnCli)");
  assert.ok(
    uses.every((l) => /const PATH_FALLBACK|return spawnSyncCmd\(PATH_FALLBACK, args, rest\)/.test(l)),
  );
  const cmdSpawns = client.split(/\r?\n/).filter((l) => !isComment(l) && /spawnSyncCmd\(/.test(l));
  assert.equal(cmdSpawns.length, 1, "the only PATH-resolved spawn in cli-resolve.mjs is the fallback");
});

test("resolveCli reads an existing install: entry + version + identity, no spawn", () => {
  // Whatever this box has: the project-owned tree, or a global install used as-is.
  const c = resolveCli();
  if (c.source === "path-fallback" || c.source === "rejected") return; // nothing usable here
  assert.ok(["mcp-external", "legacy", "global"].includes(c.source), c.source);
  if (c.source === "mcp-external")
    assert.match(c.entry.replaceAll("\\", "/"), /\.playdreams\/mcp-external\/.*unity-mcp-cli/);
  else assert.match(c.entry.replaceAll("\\", "/"), /unity-mcp-cli/);
  assert.equal(cliVersion(c), c.version, "the version comes from package.json, not --version");
  assert.equal(cliIdentity(c), `${c.source}:${c.identity}`);
});

test("gate cache key = installation identity: a new install, or a fallback, invalidates the cache", () => {
  const now = 1_000_000;
  const a = cliIdentity({ source: "mcp-external", identity: "/t1/cli.js|0.72.1|sha-a" });
  const b = cliIdentity({ source: "mcp-external", identity: "/t2/cli.js|0.72.1|sha-b" });
  const fresh = { key: a, version: "0.72.1", ts: now - 1000 };
  assert.equal(isCacheFresh(fresh, a, now), true);
  assert.equal(isCacheFresh(fresh, b, now), false, "same version, another tree: re-gate");
  assert.equal(isCacheFresh(fresh, cliIdentity({ source: "path-fallback" }, "0.72.1"), now), false);
  assert.equal(isCacheFresh({ version: "0.72.1", ts: now - 1000 }, a, now), false, "old cache");
});
