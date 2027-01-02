// The GAME fields of the "where you left off" note (handoff-note.mjs): how to launch the build,
// what last verified it (and whether that is still the build on disk), this month's spend and the
// last recorded failure. Every field comes from a RECORD — the project config and engine files, the
// runners' verify record, the spend ledgers, the dev-failures counter — and an absent record leaves
// its field out: nothing here is guessed. File reads only (no process spawn).
//
// Loaded lazily by its callers (precompact-save, the handoff CLI), never by SessionStart, which only
// prints the note already on disk.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hasUnknownCost, readCosts } from "../cost-ledger.mjs";
import { DEV_FAILURES, loadStore } from "../dev-failures.mjs";
import { heldEvents } from "../ledger-pending.mjs";
import { COST_LEDGER, FEATURE_VERIFY } from "../paths.mjs";
import { sourceRevision } from "../source-fingerprint.mjs";
import { replayLedger } from "../sprite-studio-ledger.mjs";
import { storeRoot } from "../sprite-studio-paths.mjs";
import { gameDirRel, readConfig, resolveProjectEngine } from "./game-dir-config.mjs";
import { gitHeadSha } from "./git-head.mjs";

const readText = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
};
const readJson = (p) => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

/** How to run the game, from the engine's own project files. null when they are not there. */
export function deriveLaunch(root, { engine, gameDir } = {}) {
  const eng = engine ?? resolveProjectEngine(root);
  const gd = gameDir ?? gameDirRel(readConfig(root));
  const at = (f) => join(root, gd, f);
  if (eng === "godot") {
    const proj = readText(at("project.godot"));
    if (proj == null) return null;
    const main = /^run\/main_scene\s*=\s*"([^"]+)"/m.exec(proj)?.[1];
    return `godot --path ${gd}${main ? ` (main ${main})` : ""}`;
  }
  if (eng === "web") {
    const scripts = readJson(at("package.json"))?.scripts ?? {};
    const cd = gd === "." ? "" : `cd ${gd} && `;
    if (scripts.dev)
      return `${cd}npm run dev${scripts.preview ? "; build: npm run build && npm run preview" : ""}`;
    if (scripts.preview) return `${cd}npm run build && npm run preview`;
    return null;
  }
  if (eng === "unity") {
    const ver = /m_EditorVersion:\s*(\S+)/.exec(
      readText(at("ProjectSettings/ProjectVersion.txt")) ?? "",
    )?.[1];
    if (!ver) return null;
    const scene = /path:\s*(\S+\.unity)/.exec(
      readText(at("ProjectSettings/EditorBuildSettings.asset")) ?? "",
    )?.[1];
    return `open ${gd} in Unity ${ver}, press Play${scene ? ` (${scene})` : ""}`;
  }
  return null;
}

const SECTION_ORDER = [
  "smoke",
  "tests",
  "capture",
  "controlsWitness",
  "playerDriven",
  "featureChecks",
];
function sectionLabel(name, r) {
  if (name === "tests") {
    const c = r.collected;
    const passed = r.passed ?? c?.passing;
    const total = r.total ?? c?.tests;
    const failed = r.failed ?? c?.failing;
    if (Number.isInteger(passed) && Number.isInteger(total)) return `tests ${passed}/${total}`;
    if (failed > 0) return "tests FAIL";
  }
  if (r.ok === false || r.status === "fail" || r.status === "failed") return `${name} FAIL`;
  if (r.ok === true && name === "smoke") return "smoke ok";
  return name;
}

/**
 * The newest runner record: its feature, what ran for it, when, the build it bound to — and
 * `STALE` when the source on disk (or HEAD) is no longer that build. `currentRevision` and
 * `currentHead` are injectable for tests; by default both are read now.
 */
export function deriveLastVerified(root, { currentRevision, currentHead } = {}) {
  const fv = readJson(join(root, FEATURE_VERIFY));
  if (!fv || typeof fv !== "object") return null;
  const recs = SECTION_ORDER.filter((s) => fv[s]?.ranAt).map((s) => [s, fv[s]]);
  if (!recs.length) return null;
  const [, latest] = recs.reduce((a, b) => (String(b[1].ranAt) > String(a[1].ranAt) ? b : a));
  const feature = latest.featureId ?? null;
  const ran = recs
    .filter(([, r]) => (r.featureId ?? null) === feature)
    .map(([s, r]) => sectionLabel(s, r));
  const when = `${String(latest.ranAt).slice(0, 16).replace("T", " ")}Z`;
  const prov = latest.provenance ?? {};
  const build = prov.head
    ? `@${prov.head.slice(0, 8)}`
    : prov.revision
      ? `src ${prov.revision.slice(0, 8)}`
      : "";
  let fresh = "";
  if (!prov.revision) fresh = "unbound: no build fingerprint";
  else {
    let now = currentRevision;
    if (now === undefined) {
      try {
        now = sourceRevision({
          root,
          engine: prov.engine,
          gameDir: gameDirRel(readConfig(root)),
        }).revision;
      } catch {
        now = null;
      }
    }
    const head = currentHead === undefined ? gitHeadSha(root)?.slice(0, 12) : currentHead;
    if (now !== prov.revision) fresh = "STALE: source changed since";
    else if (prov.head && head && head !== prov.head) fresh = "STALE: HEAD moved";
  }
  return [`${feature ?? "no feature"}: ${ran.join(", ")}`, when, build, fresh]
    .filter(Boolean)
    .join(" · ");
}

const usd = (n) => `$${(Math.round((n ?? 0) * 100) / 100).toFixed(2)}`;
const monthStart = (now) => `${now.toISOString().slice(0, 7)}-01T00:00:00.000Z`;

/**
 * This month's spend, the parts kept apart: billed (charged/adjusted), held (reserved, not yet
 * submitted), unsettled (submitted, outcome unknown) and the count of unpriced cost rows (the cost
 * ledger keeps an unknown price as null, never 0). null when neither ledger has a row this month.
 */
export function deriveSpend(root, { now = new Date() } = {}) {
  const since = monthStart(now);
  let studio = null;
  try {
    const dir = storeRoot(root);
    if (existsSync(join(dir, "ledger"))) {
      const month = heldEvents(dir, null, now.toISOString()).filter(
        (e) => String(e.t ?? "") >= since,
      );
      if (month.length) studio = replayLedger(month);
    }
  } catch {
    return "unknown (spend ledger unreadable)";
  }
  let unpriced = 0;
  let rows = 0;
  try {
    for (const r of readCosts(join(root, COST_LEDGER))) {
      if (String(r.ts ?? "") < since) continue;
      rows += 1;
      if (hasUnknownCost(r)) unpriced += 1;
    }
  } catch {
    return "unknown (cost ledger unreadable)";
  }
  if (!studio && !rows) return null;
  const parts = [
    `${since.slice(0, 7)}: billed ${usd(studio?.chargedUsd)}`,
    `held ${usd(studio?.reservedUsd)}`,
  ];
  if (studio?.unknownUsd) parts.push(`unsettled ${usd(studio.unknownUsd)}`);
  if (unpriced) parts.push(`${unpriced} unpriced`);
  return parts.join(" · ");
}

/** The newest failure the dev-failures counter holds a signature for (null when none). */
export function deriveKnownIssue(root) {
  const file = join(root, DEV_FAILURES);
  if (!existsSync(file)) return null;
  const entries = Object.entries(loadStore(file).stories ?? {}).filter(([, e]) => e?.lastSignature);
  if (!entries.length) return null;
  const [key, e] = entries.reduce((a, b) =>
    String(b[1].updatedAt) > String(a[1].updatedAt) ? b : a,
  );
  const sig = String(e.lastSignature).replace(/^(?:- \| )+/, "");
  return `${key}: ${sig} (x${e.count}${e.repeat ? ", repeat HALT" : ""})`;
}

/** Every game field a record settles; absent record -> absent field. Never throws. */
export function deriveGameFields(root, opts = {}) {
  const out = {};
  const run = (k, fn) => {
    try {
      const v = fn();
      if (v) out[k] = v;
    } catch {
      /* an unreadable source leaves its field out */
    }
  };
  run("launch", () => deriveLaunch(root, opts));
  run("lastVerified", () => deriveLastVerified(root, opts));
  run("spend", () => deriveSpend(root, opts));
  run("knownIssue", () => deriveKnownIssue(root));
  return out;
}
