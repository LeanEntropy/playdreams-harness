// play-witness — the ENGINE-NEUTRAL controls-witness contract (D10). A witness declares a real input
// (key / click / drag) and the gameplay CONSEQUENCE it must produce: a change to a dotted path in the
// game's OWN state snapshot, never a clock. Pressing Play and seeing pixels move is not proof the
// controls work — the frame counter advances whether or not the input reached the game.
//
// This module is the shared SCHEMA + VERDICT only. The producers that inject real input and read the
// snapshot are engine-specific (Godot lands in Task 1.12, web in 3.6); until one exists the route's
// controls-witness row reports UNVERIFIED [cannot-judge], and no engine's route may reach `done`.
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { EXIT } from "./verdict.mjs";

export const SCHEMA_VERSION = 1;
export const WITNESS_FILE = "play-witness.json";
export const OPS = ["lt", "gt", "ne", "eq"];
export const ACTION_TYPES = ["key", "click", "drag"];

// Clocks are NOT consequences. A witness whose `expect.path` is a frame/time counter proves the
// engine is running, not that the input reached the game — the exact false-positive this exists to
// refuse. The validator rejects these paths.
export const EXCLUDED_PATHS = /^(frame|time|tick|elapsed|fps)(\.|$)/;

// Read a dotted path out of a state snapshot; `undefined` if any segment is missing.
export function getPath(obj, dotted) {
  return String(dotted ?? "")
    .split(".")
    .reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

// Did the declared consequence happen? `observed` is the AFTER value at the path; the comparison is
// against `expect.value` when one is given, else against the BEFORE value (did the path move as the
// witness declared). An op the schema does not know fails closed.
export function witnessVerdict({ before, after, expect } = {}) {
  const observed = getPath(after, expect?.path);
  const baseline = expect && "value" in expect ? expect.value : getPath(before, expect?.path);
  const op = expect?.op;
  const ok =
    op === "lt"
      ? observed < baseline
      : op === "gt"
        ? observed > baseline
        : op === "eq"
          ? observed === baseline
          : op === "ne"
            ? observed !== baseline
            : false;
  return { ok: ok === true, observed };
}

function actionErrors(a, where) {
  if (!a || typeof a !== "object") return [`${where}: no action`];
  if (!ACTION_TYPES.includes(a.type))
    return [`${where}: action.type must be ${ACTION_TYPES.join(" | ")}`];
  return [];
}

// Validate a play-witness.json document. Returns { ok, errors }.
export function validateWitnesses(doc) {
  if (!doc || typeof doc !== "object") return { ok: false, errors: ["not an object"] };
  const list = Array.isArray(doc.witnesses) ? doc.witnesses : null;
  if (!list) return { ok: false, errors: ["witnesses[] is required"] };
  const errors = [];
  if (!list.length) errors.push("witnesses[] is empty — a suite with no witness proves nothing");
  const ids = new Set();
  list.forEach((w, i) => {
    const where = `witness ${w?.id ?? `#${i}`}`;
    if (!w?.id || typeof w.id !== "string") errors.push(`${where}: id is required`);
    else if (ids.has(w.id)) errors.push(`${where}: duplicate id "${w.id}"`);
    else ids.add(w.id);
    errors.push(...actionErrors(w?.action, where));
    const ex = w?.expect;
    if (!ex || typeof ex !== "object") {
      errors.push(`${where}: expect is required`);
      return;
    }
    if (typeof ex.path !== "string" || !ex.path) errors.push(`${where}: expect.path is required`);
    else if (EXCLUDED_PATHS.test(ex.path))
      errors.push(
        `${where}: expect.path "${ex.path}" is a CLOCK, not a gameplay consequence — a frame/time counter advancing proves the engine runs, not that the input reached the game`,
      );
    if (!OPS.includes(ex.op)) errors.push(`${where}: expect.op must be ${OPS.join(" | ")}`);
  });
  return { ok: errors.length === 0, errors };
}

// Load + validate a game dir's play-witness.json. `absent` when there is none (the honest default:
// most builds have not written one yet); `invalid` names the schema errors; `ok` carries the doc.
export function loadWitnesses(gameRoot) {
  const path = join(gameRoot, WITNESS_FILE);
  if (!existsSync(path)) return { status: "absent" };
  let doc;
  try {
    doc = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return { status: "invalid", errors: [`unreadable ${WITNESS_FILE}: ${e.message}`] };
  }
  const v = validateWitnesses(doc);
  return v.ok ? { status: "ok", doc } : { status: "invalid", errors: v.errors };
}

// The record a producer writes into feature-verify.json's `controlsWitness` section. `ok` only when
// EVERY declared witness passed; `absent` when nothing was declared (a suite that measured nothing is
// never a pass).
export function witnessRecord({ results = [], engine, producer } = {}) {
  if (!Array.isArray(results) || !results.length)
    return { status: "absent", ok: false, engine, producer, results: [] };
  return { status: "ok", ok: results.every((r) => r?.ok === true), engine, producer, results };
}

// The completion-time VERDICT over an already-written controlsWitness record (the row spawns this;
// the engine-specific PRODUCER wrote the record). Engine-neutral: a record is a PASS only when a
// producer measured witnesses AND every one moved its consequence. Absent, unverifiable or any
// failing witness is a FAIL — a build that never proved a real input reached the game is not done.
export function verifyRecordDoc(featureVerify) {
  const rec = featureVerify?.controlsWitness;
  if (!rec)
    return { ok: false, reason: `no controlsWitness record in ${WITNESS_FILE}'s verify file` };
  if (rec.status === "absent")
    return {
      ok: false,
      reason: "the controls-witness producer measured nothing (no witnesses ran)",
    };
  if (rec.ok !== true)
    return {
      ok: false,
      reason: `the controls witness did not pass (status ${rec.status ?? "?"}) — ${
        (rec.results ?? [])
          .filter((r) => r?.ok !== true)
          .map((r) => r?.id ?? "?")
          .join(", ") || "no passing results"
      }`,
    };
  return {
    ok: true,
    reason: `controls witness passed (${rec.results.length} witness(es), ${rec.engine})`,
  };
}

function readJsonOr(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

// CLI: `play-witness.mjs --verify --record <feature-verify.json>` — the completion row's verifier.
// Exit 0 PASS, exit 1 FAIL (the record is absent, unverifiable, or a witness did not move a
// consequence). It reads the record ONLY; the producer (`controls-witness-godot.mjs --run --record`)
// is what runs the game and writes it.
export function main(argv = process.argv.slice(2)) {
  if (!argv.includes("--verify")) {
    console.error("usage: play-witness.mjs --verify --record <feature-verify.json>");
    process.exit(EXIT.unverifiable);
  }
  const i = argv.indexOf("--record");
  const recordPath = i !== -1 ? argv[i + 1] : ".playdreams/var/state/feature-verify.json";
  const v = verifyRecordDoc(readJsonOr(recordPath, null));
  console.log(`[${v.ok ? "V" : "X"}] controlsWitness: ${v.reason}`);
  process.exit(v.ok ? EXIT.pass : EXIT.fail);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
