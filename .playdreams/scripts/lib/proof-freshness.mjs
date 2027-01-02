// proof-freshness — does the saved proof (smoke, tests, capture) describe the code as it is NOW?
// The turn-end gate (hooks/verify-feature-gate.mjs) asks; stampProvenance (feature-verify-record.mjs)
// writes the answer's other half, `provenance.codeRevision`.
//
// THE CODE REVISION is not `provenance.revision` (source-fingerprint.mjs): that one covers docs/, or
// the whole repo when the game sits at the root, so a design edit would read as a code change. This
// one covers the game folder's source files only: the engine's source extensions (sourceExtFor) plus
// its project files. Docs, media, settings/report data (.json, .csv on Godot and Unity) and sidecars
// (.import, .uid, .meta) never move it. Build and tool folders are skipped at the TOP of the game
// folder only, so game code in scripts/build/ still counts. Linked folders are not followed.
//
// THE CACHE (code-hash-cache.json) is a speed hint; a wrong "unchanged" is worse than a slow answer.
// An entry is trusted only when size, mtime, ctime and inode all match AND both times are >2s older
// than the moment the file was hashed (the racy-git rule: an edit in the same clock tick is re-hashed).
// ctime catches an edit that keeps size and mtime. Runners that write proof pass trustCache:false. A
// damaged cache means a full hash.
//
// ONCE PER CODE VERSION (proof-gate.json): stale proof, and outside the implementation stage any
// block, stops a turn at most once per feature and code revision. The stamp is saved BEFORE the block;
// one that cannot be saved means no block, or the same code would block every turn.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { readJsonSafe, STATE_DIR } from "../paths.mjs";
import { adapterFor, skipDirRe, sourceExtFor } from "../reference-engine-adapter.mjs";
import { withFileLock, writeFileAtomic } from "../sprint-status.mjs";
import { gameDirRel, readConfig, resolveProjectEngine } from "./game-dir-config.mjs";

export const CODE_HASH_CACHE = `${STATE_DIR}/code-hash-cache.json`;
export const PROOF_GATE = `${STATE_DIR}/proof-gate.json`;
const CACHE_VERSION = 1;
const RACY_MS = 2000;
const MAX_STAMPS = 500;
const SECTIONS = ["smoke", "tests", "capture"];
const HASH_RE = /^[0-9a-f]{64}$/;

// Files (relative to the game folder) that change how the game runs but have no source extension.
const PROJECT_FILES = {
  godot: ["project.godot", "override.cfg"],
  unity: [
    "ProjectSettings/ProjectVersion.txt",
    "Packages/manifest.json",
    "Packages/packages-lock.json",
  ],
  web: [],
};
// Godot's Android build template (an export copies the project's own files into it), and old ones kept.
const GENERATED_DIR = /^android\/build(?:$|-(?:\d+\.\d+|old))/;

/** The code files under the game folder: { files, unreadable }, sorted game-relative paths. */
function codeFiles(base, engine) {
  const exts = new Set(sourceExtFor(engine));
  const project = new Set(PROJECT_FILES[engine]);
  const skipTop = skipDirRe(adapterFor(engine));
  const skipDir = (name, rel) =>
    name.startsWith(".") ||
    name === "node_modules" ||
    (name === rel && skipTop.test(name)) ||
    GENERATED_DIR.test(rel);
  const files = [];
  const unreadable = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(join(base, dir), { withFileTypes: true });
    } catch {
      unreadable.push(dir);
      return;
    }
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!skipDir(e.name, rel)) walk(rel);
      } else if (exts.has(extname(e.name).toLowerCase()) || project.has(rel)) files.push(rel);
    }
  };
  walk("");
  return { files: files.sort(), unreadable: unreadable.sort() };
}

const statOrNull = (p) => {
  try {
    return statSync(p);
  } catch {
    return null;
  }
};

const trusted = (e, st) =>
  !!e &&
  HASH_RE.test(e.hash) &&
  e.size === st.size &&
  e.mtimeMs === st.mtimeMs &&
  e.ctimeMs === st.ctimeMs &&
  e.ino === st.ino &&
  Math.max(st.mtimeMs, st.ctimeMs) < e.at - RACY_MS;

function hashEntry(abs, st, now) {
  const at = now(); // before the read: an edit after it can never look older than the entry
  try {
    const hash = createHash("sha256").update(readFileSync(abs)).digest("hex");
    return { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, at, hash };
  } catch {
    return null;
  }
}

/**
 * The fingerprint of the game's code: { revision, files, hashed }. `hashed` counts files actually read
 * (cache misses). Throws EngineUnknownError on an engine the harness does not know.
 */
export function codeRevision({
  root = ".",
  engine = resolveProjectEngine(root) ?? "godot",
  gameDir = gameDirRel(readConfig(root)),
  trustCache = true,
  save = true, // false: only asking, the cache file stays as it is
  now = Date.now,
} = {}) {
  const base = join(root, gameDir);
  const { files, unreadable } = codeFiles(base, engine);
  const cachePath = join(root, CODE_HASH_CACHE);
  const prev = trustCache ? readJsonSafe(cachePath, null) : null;
  const usable = prev?.version === CACHE_VERSION && prev.gameDir === gameDir;
  const old = new Map(usable ? Object.entries(prev.entries ?? {}) : []);
  const entries = {};
  const h = createHash("sha256");
  let hashed = 0;
  for (const rel of files) {
    const abs = join(base, rel);
    const st = statOrNull(abs);
    let e = old.get(rel);
    if (!st || !trusted(e, st)) {
      hashed += 1;
      e = st && hashEntry(abs, st, now);
    }
    if (e) entries[rel] = e;
    h.update(`${rel}\0${e?.hash ?? "unreadable"}\n`);
  }
  for (const dir of unreadable) h.update(`${dir}/\0unreadable\n`);
  if (save && (hashed || old.size !== files.length)) {
    try {
      writeFileAtomic(
        cachePath,
        `${JSON.stringify({ version: CACHE_VERSION, gameDir, entries })}\n`,
      );
    } catch {
      /* a cache that cannot be written only costs a re-hash next time */
    }
  }
  return { revision: h.digest("hex").slice(0, 16), files: files.length, hashed };
}

/** Which sections ran on other code than `revision` (stale), and which do not say (unknown). */
export function staleProof(recorded, revision) {
  const of = (k) => recorded?.[k]?.provenance?.codeRevision;
  return {
    stale: SECTIONS.filter((k) => of(k) && of(k) !== revision),
    unknown: SECTIONS.filter((k) => recorded?.[k] && !of(k)),
  };
}

/**
 * May this code version stop the turn? True at most once per feature and revision. `stamp:false` (the
 * runtime's loop guard is up, so the block will be stood down) answers without spending it.
 */
export function blockOnce({ root, featureId, revision, stamp = true }) {
  const target = join(root, PROOF_GATE);
  const key = `${featureId}:${revision}`;
  const seen = () => {
    const list = readJsonSafe(target, null)?.blocked;
    return Array.isArray(list) ? list : [];
  };
  if (seen().includes(key)) return false;
  if (!stamp) return true;
  try {
    const held = withFileLock(
      target,
      () => {
        const blocked = seen();
        if (blocked.includes(key)) return false;
        blocked.push(key);
        writeFileAtomic(target, `${JSON.stringify({ blocked: blocked.slice(-MAX_STAMPS) })}\n`);
        return true;
      },
      { retries: 10 },
    );
    return held.ok && held.value;
  } catch {
    return false;
  }
}

const RUN = "node .playdreams/scripts";
const UNITY_RUN = `Unity \`tests-run\` piped through \`${RUN}/unity-verify-record.mjs --from-tests-run -`;
/** The runner that writes each record again, per engine. */
export const REFRESH = {
  godot: {
    smoke: `\`${RUN}/run-smoke.mjs\``,
    tests: `\`${RUN}/run-smoke.mjs --record-tests\``,
    capture: `\`${RUN}/run-capture.mjs <scene> <label>\``,
  },
  unity: {
    smoke: `${UNITY_RUN}\``,
    tests: `${UNITY_RUN} --section tests\``,
    capture: `\`${RUN}/unity-verify-record.mjs --png <abs.png>\``,
  },
  web: {
    smoke: `\`${RUN}/run-web-smoke.mjs --dir <abs>\``,
    tests: `\`${RUN}/run-web-smoke.mjs --dir <abs> --full\``,
    capture: `\`${RUN}/run-web-capture.mjs --dir <abs> --label <l>\``,
  },
};
export const ACCEPT = "or end the turn again to accept it as it is";
const ENDS = "This code version was already reported; the turn ends";

/**
 * Do the records describe the current code? Reads only (`save:false` leaves the hash cache alone too).
 * { stale: [sections], revision, what } when some ran on older code, else { stale: [], warning? }.
 */
export function proofAge({ cwd: root, state, recorded, save = true }) {
  const featureId = state?.feature?.id ?? null;
  let revision;
  try {
    revision = codeRevision({ root, save }).revision;
  } catch (err) {
    const warning = `proof: NOT verified against the current code (${err.message})`;
    return { stale: [], warning };
  }
  const { stale, unknown } = staleProof(recorded, revision);
  const what = `${stale.join(", ")} of feature ${featureId} ran before the code last changed`;
  if (stale.length) return { stale, revision, what };
  if (!unknown.length) return { stale };
  return {
    stale,
    warning: `proof: not verified against the current code: ${unknown.join(", ")} of feature ${featureId} carry no code version (the next run adds it)`,
  };
}

/**
 * The turn-end answer to a stale proofAge: a block once per code version, then a warning. The block is
 * `counted`: limitBlock must not count it again.
 */
export function staleBlock(
  { stale, revision, what },
  { cwd: root, state, engine, stopHookActive },
) {
  const featureId = state?.feature?.id ?? null;
  if (!blockOnce({ root, featureId, revision, stamp: !stopHookActive }))
    return { warning: `proof: NOT verified on the current code: ${what}. ${ENDS}.` };
  const runs = stale.map((k) => `${k}: ${REFRESH[engine ?? "godot"][k]}`).join("; ");
  const reason = `Feature marked done but its proof is outdated: ${what}. Run again (${runs}), ${ACCEPT}.`;
  return { counted: true, payload: { decision: "block", reason } };
}

const firstLine = (s) => {
  const l = String(s ?? "").split("\n")[0];
  return l.length > 200 ? `${l.slice(0, 200)}…` : l;
};

/**
 * The last step for an ordinary Godot or Unity project. In the implementation stage a block stands
 * every turn; in any other stage it stands once per code version, so an old finished project is never
 * stopped every turn. A web project is untouched, and so is a block staleBlock already counted.
 */
export function limitBlock(result, { cwd: root, state, stopHookActive }) {
  const { counted, ...r } = result;
  if (!r.block || counted || state?.engine?.engine === "web") return r;
  const reason = r.payload.reason;
  if (state?.stage === "implementation")
    return {
      ...r,
      payload: {
        ...r.payload,
        reason: `${reason} The user can end the turn again to leave it open; the next turn checks again.`,
      },
    };
  let first = false;
  try {
    const { revision } = codeRevision({ root });
    const featureId = state?.feature?.id ?? null;
    first = blockOnce({ root, featureId, revision, stamp: !stopHookActive });
  } catch {
    /* no code version to count by: say it, never block every turn */
  }
  if (first) return { ...r, payload: { ...r.payload, reason: `${reason} Fix it, ${ACCEPT}.` } };
  return {
    block: false,
    featureId: r.featureId,
    warning: `NOT verified: ${firstLine(reason)} ${ENDS}.`,
  };
}
