// feature-contract-store — disk side of feature contracts: where they live, the locked atomic write,
// the glob matcher and the gameDir file walk the validator and the owner resolver share.
//
// Contracts sit beside the feature docs, `docs/features/<ID>.contract.json` at the PROJECT root
// (where docs/GDD.md and docs/features/*.md already live — not under gameDir). `paths` globs and
// check targets are relative to the GAME dir (config.gameDir).
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { gameDirRel, readConfig } from "../game-dir.mjs";
import { STATE_DIR } from "../paths.mjs";
import { acquireLock, releaseLock } from "../sprite-studio-lock.mjs";
import { execFileSync } from "./env-child.mjs";
import { assertFeatureId, ContractError, emptyContract, SCHEMA } from "./feature-contract-core.mjs";

export const FEATURES_DIR = "docs/features";
export const UNOWNED_REL = `${FEATURES_DIR}/_unowned.json`;
export const CONTRACT_LOCK = `${STATE_DIR}/feature-contract.wlock`;
export const CONTRACT_SUFFIX = ".contract.json";
export const contractRel = (id) => `${FEATURES_DIR}/${assertFeatureId(id)}${CONTRACT_SUFFIX}`;

export function readContract(root, id) {
  const p = join(root, contractRel(id));
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    throw new ContractError("BAD_JSON", `${contractRel(id)} is not valid JSON: ${e.message}`);
  }
}

export function listContractIds(root) {
  let names;
  try {
    names = readdirSync(join(root, FEATURES_DIR));
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  return names
    .filter((n) => n.endsWith(CONTRACT_SUFFIX))
    .map((n) => n.slice(0, -CONTRACT_SUFFIX.length))
    .sort();
}

/**
 * The ONE write path: under the owner-token lock, re-read, apply `mutate` (which returns its own
 * result), bump `revision`, stamp `updatedAt`, write atomically. Returns { contract, result }.
 */
export function writeContract(
  root,
  id,
  mutate,
  { now = () => new Date().toISOString(), lockOpts = {} } = {},
) {
  assertFeatureId(id);
  const held = acquireLock(join(root, CONTRACT_LOCK), { waitMs: 5000, log: () => {}, ...lockOpts });
  try {
    const cur = readContract(root, id);
    if (cur && cur.schema !== SCHEMA)
      throw new ContractError(
        "BAD_SCHEMA",
        `${contractRel(id)} has schema ${cur.schema}, expected ${SCHEMA}`,
      );
    const c = cur ? structuredClone(cur) : emptyContract(id);
    const result = mutate(c);
    c.revision = (cur?.revision ?? 0) + 1;
    c.updatedAt = now();
    const dest = join(root, contractRel(id));
    mkdirSync(dirname(dest), { recursive: true });
    const tmp = `${dest}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(c, null, 2)}\n`);
    renameSync(tmp, dest);
    return { contract: c, result };
  } finally {
    releaseLock(held, { log: () => {} });
  }
}

/** git's blob id for `text` — the sha `git hash-object` would print, computed without a spawn. */
export function gitBlobSha(text) {
  const buf = Buffer.from(text, "utf8");
  return createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
}

/** { tracked, sha, dirty } for the contract file: one `git ls-files -s` spawn; fails soft. */
export function contractBlob(root, id) {
  const rel = contractRel(id);
  let text;
  try {
    text = readFileSync(join(root, rel), "utf8");
  } catch {
    return { tracked: false, sha: null, dirty: false };
  }
  const sha = gitBlobSha(text);
  let line = "";
  try {
    line = String(
      execFileSync("git", ["ls-files", "-s", "--", rel], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    ).trim();
  } catch {}
  if (!line) return { tracked: false, sha, dirty: false };
  return { tracked: true, sha, dirty: line.split(/\s+/)[1] !== sha };
}

/** `**` any depth (incl. none), `*` within a segment, `?` one char, `{a,b}` alternation. */
export function globToRegExp(glob) {
  const g = String(glob).replaceAll("\\", "/").replace(/^\.\//, "");
  let re = "";
  let depth = 0;
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === "*" && g[i + 1] === "*") {
      const slash = g[i + 2] === "/";
      re += slash ? "(?:[^/]*/)*" : ".*";
      i += slash ? 2 : 1;
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else if (ch === "{") {
      re += "(?:";
      depth++;
    } else if (ch === "}" && depth) {
      re += ")";
      depth--;
    } else if (ch === "," && depth) re += "|";
    else re += ch.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

// Never content a glob can mean: VCS, dependency and engine caches.
const SKIP_DIRS = new Set([".git", "node_modules", ".godot", ".import", "Library", "Temp", "obj"]);

/** Every file under `base`, as posix paths relative to it. */
export function listFiles(base) {
  const out = [];
  const walk = (rel) => {
    let ents;
    try {
      ents = readdirSync(join(base, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(r);
      } else if (e.isFile()) out.push(r);
    }
  };
  walk("");
  return out;
}

/** { rel, abs } of the game dir under `root`. */
export function gameDirOf(root) {
  const rel = gameDirRel(readConfig(root));
  return { rel, abs: join(root, rel) };
}

/** Civi's explicit no-feature globs: `{ "globs": ["x/**" | {"glob","reason"}] }`. */
export function readUnowned(root) {
  const p = join(root, UNOWNED_REL);
  if (!existsSync(p)) return [];
  let j;
  try {
    j = JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    throw new ContractError("BAD_JSON", `${UNOWNED_REL} is not valid JSON: ${e.message}`);
  }
  return (Array.isArray(j?.globs) ? j.globs : [])
    .map((g) => (typeof g === "string" ? g : g?.glob))
    .filter((g) => typeof g === "string" && g);
}
