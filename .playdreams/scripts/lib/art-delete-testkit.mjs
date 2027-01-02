// Fixtures for the delete and trash suites (plan 2026-11-20 D1): a one-root Godot project with an
// in-game sprite (its .import, harness sheet sidecar and an authored .tres), a scene that uses it,
// a wip sketch with a .meta and a neutral sidecar, and a fault-injecting fs that simulates a crash
// at a chosen call (every later call fails too, so nothing runs after the "crash").
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { appendEvent, readEvents } from "../art-registry.mjs";
import { resolveWriteTarget } from "../art-write-root.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const sha = (b) => createHash("sha256").update(b).digest("hex");

export function put(root, rel, data) {
  const abs = join(root, rel);
  fs.mkdirSync(dirname(abs), { recursive: true });
  fs.writeFileSync(abs, data);
  return abs;
}

export const HERO = "Game/art/hero.png";
export const SKETCH = "art/wip/sketch.png";

/** { root, target, hero: { rel, sha256, bytes, artId }, sketch: {...} } — a fresh project. */
export function project(prefix = "d1-") {
  const root = fs.realpathSync.native(makeTempDir(prefix));
  put(root, ".playdreams/config.json", JSON.stringify({ gameDir: "Game", gameDirMode: "subdir" }));
  put(root, "Game/project.godot", "config_version=5\n");
  const heroBytes = Buffer.from(`hero-${prefix}-${Math.random()}`);
  put(root, HERO, heroBytes);
  put(root, `${HERO}.import`, 'importer="texture"\nuid="uid://b1hero"\n');
  put(root, "Game/art/hero.sheet.json", '{"grid":[4,1]}\n');
  put(root, "Game/art/hero.tres", '[gd_resource]\n[ext_resource path="res://art/hero.png"]\n');
  put(root, "Game/scenes/main.tscn", '[gd_scene]\n\n[ext_resource path="res://art/hero.png"]\n');
  const sketchBytes = Buffer.from("sketch");
  put(root, SKETCH, sketchBytes);
  put(root, `${SKETCH}.meta`, "guid: 0123456789abcdef0123456789abcdef\n");
  put(root, "art/wip/sketch.neutral.json", "{}\n");
  const reg = (rel, bytes) =>
    appendEvent(root, { type: "observed", file: { path: rel, sha256: sha(bytes), kind: "image" } })
      .artId;
  const target = resolveWriteTarget(root, { cwd: root });
  return {
    root,
    target,
    hero: { rel: HERO, sha256: sha(heroBytes), bytes: heroBytes, artId: reg(HERO, heroBytes) },
    sketch: {
      rel: SKETCH,
      sha256: sha(sketchBytes),
      bytes: sketchBytes,
      artId: reg(SKETCH, sketchBytes),
    },
  };
}

export const trashRoot = (root) => join(root, ".playdreams/var/art/trash");

/** sha256 of root/rel, or null when absent. */
export function shaAt(root, rel) {
  try {
    return sha(fs.readFileSync(join(root, rel)));
  } catch {
    return null;
  }
}

/** Every `deleted` event of `root`'s registry has a later `restored` with its trashId. */
export function unpairedDeletes(root) {
  const open = new Map();
  for (const ev of readEvents(root).events) {
    if (ev.type === "deleted") open.set(ev.trashId, ev);
    if (ev.type === "restored") open.delete(ev.trashId);
  }
  return [...open.keys()];
}

/**
 * A node:fs stand-in. `crash(op, args, n, path)` (n = this op's call count, path = the file it
 * touches, for writeSync/fsyncSync the path its fd was opened on) returning true makes that
 * call fail and every later call fail ("the process died"); a crashing writeSync first writes half
 * its bytes (a torn copy). `transient`: only the matching call fails. `exdev(src, dst)` true makes
 * that renameSync fail with EXDEV only. `nth(k, pred)` is true on the k-th call `pred` matches.
 */
export function nth(k, pred) {
  let seen = 0;
  return (...a) => pred(...a) && ++seen === k;
}

export function faultyFs({ crash = () => false, exdev = () => false, transient = false } = {}) {
  const counts = new Map();
  const fds = new Map(); // fd → the path it was opened on, so a predicate can judge writeSync
  const state = { crashed: false, at: null };
  const die = (op) => {
    const e = new Error(`injected crash at ${op}`);
    e.code = "EINJECTED";
    return e;
  };
  const wrap = (op, f) => {
    const w = (...args) => {
      if (state.crashed) throw die(op);
      const n = (counts.get(op) ?? 0) + 1;
      counts.set(op, n);
      if (op === "renameSync" && exdev(String(args[0]), String(args[1]))) {
        const e = new Error("EXDEV: cross-device link not permitted");
        e.code = "EXDEV";
        throw e;
      }
      const path = op === "writeSync" || op === "fsyncSync" ? fds.get(args[0]) : String(args[0]);
      if (crash(op, args, n, slash(path ?? ""))) {
        if (transient) throw die(op); // this one call fails; the process lives on
        state.crashed = true;
        state.at = op;
        if (op === "writeSync" && Buffer.isBuffer(args[1]))
          f(
            args[0],
            args[1],
            args[2] ?? 0,
            Math.max(1, Math.floor((args[3] ?? args[1].length) / 2)),
          );
        for (const fd of fds.keys()) // a dead process's handles close with it
          try {
            fs.closeSync(fd);
          } catch {}
        throw die(op);
      }
      const r = f(...args);
      if (op === "openSync") fds.set(r, String(args[0]));
      if (op === "closeSync") fds.delete(args[0]);
      return r;
    };
    if (f.native) w.native = wrap(`${op}.native`, f.native);
    return w;
  };
  const out = { state };
  for (const [k, v] of Object.entries(fs)) out[k] = typeof v === "function" ? wrap(k, v) : v;
  return out;
}

export const slash = (p) => String(p).replaceAll("\\", "/");
