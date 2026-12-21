// Test helper (never shipped): a fresh install of one engine exactly as the install-into CLI does
// it (install, record the engine, project), and a path -> sha256 map of the configuration surfaces
// an engine's track decides. Shared by the production golden and the web-track tests.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { install } from "./install-into.mjs";
import { readTrack } from "./lib/engine-track.mjs";
import { setEngineVersion } from "./lib/engine-version.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { buildMcpConfig } from "./mcp-build.mjs";
import { build } from "./projection-build.mjs";

export const SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SURFACES = ["CLAUDE.md", "AGENTS.md", ".mcp.json"];
const SUBTREES = [".claude"];

export const sha = (buf) =>
  createHash("sha256").update(String(buf).replace(/\r\n/g, "\n")).digest("hex");

export function walk(root, rel, out = []) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) return out;
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const child = `${rel}/${e.name}`;
    if (e.isDirectory()) walk(root, child, out);
    else out.push(child);
  }
  return out;
}

// A fixture value, not a harness default (there is none); it keeps the golden hashes stable.
const FIXTURE_VERSION = { godot: "4.7", unity: "6", web: "phaser-4" };

export function installFresh(engine, sourceRoot = SOURCE) {
  const target = makeTempDir(`track-${engine}-`);
  install({ sourceRoot, targetRoot: target, engine, gitTracked: () => [] });
  const cp = path.join(target, ".playdreams", "config.json");
  const fresh = { ...JSON.parse(fs.readFileSync(cp, "utf8")), engineVersions: {} };
  const c = setEngineVersion(fresh, engine, FIXTURE_VERSION[engine]);
  c.engine = engine;
  fs.writeFileSync(cp, `${JSON.stringify(c, null, 2)}\n`);
  // As the CLI does for a non-track engine: recompose .mcp.json for the recorded engine, with an
  // EMPTY env, so neither an OS-env key (FIGMA_PAT) nor the source checkout's .mcp.json leaks in.
  if (!readTrack(fs, target, engine)) {
    const mcp = buildMcpConfig({ root: target, env: {} });
    fs.writeFileSync(path.join(target, ".mcp.json"), `${JSON.stringify(mcp, null, 2)}\n`);
  }
  build({ root: target });
  return target;
}

export function surfaceHashes(target) {
  const files = SURFACES.filter((f) => fs.existsSync(path.join(target, f)));
  for (const t of SUBTREES) walk(target, t, files);
  const out = {};
  for (const f of files.sort()) out[f] = sha(fs.readFileSync(path.join(target, f)));
  return out;
}
