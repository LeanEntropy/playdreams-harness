// player-driven — "pressing Play gives me the GAME, not the test harness."
//
// THE DEFECT THIS EXISTS FOR. A device perf/conformance probe was registered as a normal
// `[autoload]` in project.godot and its `_ready()` unconditionally started the sampler AND
// ran the conformance driver against the live board. The player pressed Play and watched
// the game play itself. Nothing in the pipeline reported it, because nothing measured it:
// boot-smoke saw a clean boot, capture saw a non-blank frame, the conformance suite saw
// its own driver succeed. Every instrument was green while the shipped game was unplayable.
//
// TWO CHECKS, AND ONLY ONE OF THEM IS AUTHORITATIVE.
//
//   1. BEHAVIOURAL (authoritative). Launch the real main scene, send NO input, let the boot
//      transition settle, then capture a burst of frames spaced apart in time and ask whether
//      the picture PERMANENTLY AND BROADLY changed on its own. It tests behaviour, so it
//      cannot be satisfied by writing code in a shape the audit likes.
//
//   2. STATIC AUDIT (cheap pre-filter). Every `[autoload]` must be inert on a bare launch:
//      an activation on the entry path (`_init`/`_ready`/`_enter_tree`) must be dominated by
//      a command-line guard. This is a STATIC APPROXIMATION and is honest about it — a novel
//      driver whose activation matches none of the recognised shapes slips through, which is
//      exactly why it is the pre-filter and not the gate.
//
// WHY NOT the obvious "capture N frames and assert they are pixel-identical". Idle animation,
// a breathing button, a particle loop and a shader scroll all move without anyone playing, and
// a gate that fails on them is a gate that gets disabled inside a week. The discriminator is
// not motion, it is PERMANENCE: an idle animation oscillates around its starting frame and
// returns to it; a game driving itself walks away from that frame and never comes back.
//
// WHY NOT "assert no driver marker on stdout". A driver that prints nothing is invisible to it,
// and the marker vocabulary is per-project. It measures narration, not behaviour.
//
// THE KNOWN BLIND SPOT, found by running this gate against a self-playing project and watching
// it PASS. The behavioural check compares against the first SAMPLED frame, so autoplay that
// finishes entirely inside the settle window leaves nothing to observe and reads as a still
// screen. Two things follow, and they are why both checks are mandatory rather than either being
// optional: `settleFrames` is kept small (0.5 s — long enough for a boot transition, short enough
// to be inside almost any real driver's run), and the STATIC AUDIT is the check that covers this
// case, because a driver that finishes fast still had to be STARTED on the entry path. The two
// checks fail in opposite directions: the audit misses drivers whose shape it does not recognise,
// the behavioural check misses drivers that finish too fast. Neither is redundant.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expandSymbols, stringSymbols } from "./gdscript-symbols.mjs";
import { frameDelta } from "./motion-verdict.mjs";
import { decodePng } from "./png-codec.mjs";

// ── 1. The static audit ──────────────────────────────────────────────────────

// The functions Godot calls on a BARE LAUNCH, for a Node registered as an autoload or attached to
// the main scene. These are the only ways code runs without anyone asking for it.
export const ENTRY_FUNCS = ["_init", "_ready", "_enter_tree"];

// `_initialize` is DELIBERATELY EXCLUDED, and this is the justification rather than an oversight.
// It is the entry point of a `SceneTree` script, which Godot runs ONLY under an explicit
// `godot --script <path>` invocation — a script cannot be an autoload and cannot be a main scene,
// so no bare launch can reach it. That explicit invocation IS the arming, exactly as `--pd-probe`
// is for the perf probe. Including it would flag the harness's own `conformance_probe.gd`
// (`extends SceneTree`, documented as `godot --headless --script …`) as an unguarded driver, which
// is a false positive: driving the game is precisely what that file is FOR, and it can only run
// when someone names it on the command line. An audit that cries wolf on the one legitimate driver
// is an audit people switch off.
export const EXCLUDED_ENTRY_FUNCS = ["_initialize"];

// The activation shapes a bare launch must not reach. Each is STRUCTURAL — a thing the
// script DOES — rather than a name it happens to carry, because a rule keyed on names is a
// rule you evade by renaming the file. (`conformance`/`autoplay`/`probe` DO appear below,
// but only as the argument to a load/preload of a script that is then driven — the
// instantiation itself is the structural part.)
export const ACTIVATIONS = [
  {
    id: "process-enable",
    re: /\b(set_process|set_physics_process)\s*\(\s*true\s*\)/,
    detail: "turns its own per-frame processing on, so it starts running the moment the game boots",
    // AUTOLOADS ONLY. A main scene enabling its own `_process` is what every game does; flagging
    // it would fire on every project and the gate would be switched off within a week. On an
    // autoload — a singleton nobody asked for — self-starting per-frame work IS the defect shape.
    autoloadOnly: true,
  },
  {
    id: "synthetic-input",
    re: /\bInput\s*\.\s*(parse_input_event|action_press|action_release)\b|\bInputEventAction\s*\.\s*new\b/,
    detail: "injects synthetic input — it is playing the game on the player's behalf",
  },
  {
    id: "scenario-drive",
    re: /\b(run_scenario|run_scenarios|play_scenario|observe_durations|autoplay|auto_play|simulate_\w+)\s*\(/,
    detail: "calls a scenario/autoplay driver entry point",
  },
  {
    id: "driver-instantiation",
    re: /\b(load|preload)\s*\(\s*"[^"]*(conformance|autoplay|auto_play|driver|probe|replay|bot)[^"]*"\s*\)/i,
    detail: "loads a test/conformance/autoplay driver script",
  },
];

// `OS.get_cmdline_args()` / `OS.get_cmdline_user_args()` — the ONLY channel a player launch
// cannot accidentally carry, which is what makes it the guard the gate accepts.
const CMDLINE_RE = /\bOS\s*\.\s*get_cmdline_(user_)?args\s*\(/;
const RETURN_RE = /^\s*return\b/;
const FUNC_RE = /^\s*(?:static\s+)?func\s+([A-Za-z_]\w*)\s*\(/;
const LOCAL_CALL_RE = /(?:^|[^.\w])([_a-z]\w*)\s*\(/g;

// Script-level `const NAME := "res://…/conformance_driver.gd"` values, so `load(CONFORMANCE_DRIVER)`
// matches the same rule as `load("res://…")`. Found the hard way: the real defect named its driver
// through a constant, and a literal-only detector reported it clean — the exact shape of the
// "instrument that measures nothing" failure this whole gate exists to stop. The resolution itself
// lives in gdscript-symbols.mjs, SHARED with the other static matchers, because a constant that
// resolves in one checker and not in the next is how the same script reads clean to one gate and
// defective to another.
export { stringSymbols as stringConstants } from "./gdscript-symbols.mjs";

// The `[autoload]` block of project.godot. A leading `*` means "singleton"; both forms are
// autoloads and both are audited. A `disabled` entry (Godot writes no such thing today, but
// the format allows a commented line) simply never matches.
export function parseAutoloads(text) {
  const out = [];
  let inBlock = false;
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inBlock = line === "[autoload]";
      continue;
    }
    if (!inBlock || !line || line.startsWith(";")) continue;
    const m = line.match(/^([A-Za-z_]\w*)\s*=\s*"(\*?)([^"]+)"/);
    if (!m) continue;
    out.push({ name: m[1], singleton: m[2] === "*", resPath: m[3] });
  }
  return out;
}

// The main scene, so the behavioural run launches what a player launches and not a fixture.
export function mainSceneOf(text) {
  const m = String(text ?? "").match(/^\s*run\/main_scene\s*=\s*"([^"]+)"/m);
  return m ? m[1] : null;
}

// Body lines of `func <name>` — from the signature to the next top-level `func`/annotation.
// Returns [] when the function is absent (an autoload with no `_ready` cannot activate in it).
export function functionBody(text, name) {
  const lines = String(text ?? "").split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^\\s*(?:static\\s+)?func\\s+${name}\\s*\\(`).test(l));
  if (start === -1) return [];
  const body = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (FUNC_RE.test(lines[i]) || /^@/.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body;
}

// Local functions the body calls, so a guard that lives one hop away (`_parse_args()` setting
// an `_enabled` flag) still counts. ONE hop only, deliberately: deeper inlining buys almost
// nothing and turns a cheap pre-filter into a half-built interpreter.
function localCallees(bodyLines, text) {
  const names = new Set();
  for (const line of bodyLines) {
    for (const m of line.matchAll(LOCAL_CALL_RE)) {
      const n = m[1];
      if (new RegExp(`^\\s*(?:static\\s+)?func\\s+${n}\\s*\\(`, "m").test(text)) names.add(n);
    }
  }
  return [...names];
}

// The entry path, flattened one hop: each call to a local function is replaced by that
// function's body, IN PLACE, so line order still means "happens before". `depth` records where a
// line came from — 0 = the entry function's own body, 1 = an inlined callee — because the two are
// NOT interchangeable evidence about control flow (see `auditScript`).
export function flattenedEntryPath(text, entry) {
  const out = [];
  for (const line of functionBody(text, entry)) {
    out.push({ line, depth: 0 });
    for (const callee of localCallees([line], text)) {
      for (const inner of functionBody(text, callee)) out.push({ line: inner, depth: 1 });
    }
  }
  return out;
}

// The rule, stated once: an activation is GUARDED when a command-line read and a `return`
// both appear STRICTLY BEFORE it on the flattened entry path. That is a conservative
// approximation of "the command line dominates this activation" — it accepts the correct
// shape (parse the flags, bail when absent, then activate) and rejects the defect (activate
// unconditionally). It does not attempt to prove domination; a gate is not a compiler.
export function auditScript(text, { entries = ENTRY_FUNCS, autoload = true } = {}) {
  const findings = [];
  const consts = stringSymbols(text);
  const active = ACTIVATIONS.filter((a) => autoload || !a.autoloadOnly);
  for (const entry of entries) {
    const pathLines = flattenedEntryPath(text, entry);
    if (pathLines.length === 0) continue;
    let sawCmdline = false;
    let sawReturn = false;
    for (const { line, depth } of pathLines) {
      const code = expandSymbols(line.replace(/#.*$/, ""), consts);
      // The cmdline read may live one hop away (`_parse_args()` setting a flag) — that is the
      // correct shape. The BAIL-OUT may not: only a `return` in the ENTRY function's own body
      // means "this launch stops here". Counting a callee's internal early return (e.g. the
      // headless guard inside `_run_conformance`) marked every later activation guarded, which
      // is how the real probe's driver instantiation read as clean while `_ready` was wide open.
      if (CMDLINE_RE.test(code)) sawCmdline = true;
      if (depth === 0 && RETURN_RE.test(code)) sawReturn = true;
      for (const a of active) {
        if (!a.re.test(code)) continue;
        findings.push({
          entry,
          activation: a.id,
          detail: a.detail,
          line: line.trim(),
          guarded: sawCmdline && sawReturn,
        });
      }
    }
  }
  const unguarded = findings.filter((f) => !f.guarded);
  return {
    activations: findings,
    unguarded,
    verdict: findings.length === 0 ? "inert" : unguarded.length ? "unguarded" : "guarded",
  };
}

// The script attached to a scene's root node, so the MAIN SCENE is audited too. The normal
// launch path is autoloads AND the main scene; auditing only the former leaves the obvious
// place to put an autoplay driver unwatched.
export function rootScriptOf(tscnText) {
  const m = String(tscnText ?? "").match(
    /\[ext_resource\s+type="Script"[^\]]*\bpath="([^"]+)"/,
  );
  return m ? m[1] : null;
}

// Whole project: every autoload plus the main scene's script. FAILS CLOSED on an unreadable
// autoload — a script the audit cannot open is a script it has not cleared, and absent evidence
// never reads as all-clear. The main scene is BEST-EFFORT (an unreadable/scriptless main scene is
// reported, not blocking): a scene can legitimately have no script, and the behavioural check
// covers the main scene directly by launching it.
export function auditProject({ projectGodot, readScript, readScene }) {
  const targets = parseAutoloads(projectGodot).map((a) => ({ ...a, kind: "autoload" }));
  const mainScene = mainSceneOf(projectGodot);
  if (mainScene && readScene) {
    let scriptPath = null;
    try {
      scriptPath = rootScriptOf(readScene(mainScene));
    } catch {
      /* no scene text — the behavioural check still launches it */
    }
    if (scriptPath)
      targets.push({ name: `main-scene:${scriptPath}`, resPath: scriptPath, kind: "main-scene" });
  }
  const audited = targets.map((t) => {
    let text;
    try {
      text = readScript(t.resPath);
    } catch (e) {
      return { ...t, verdict: "unreadable", reason: String(e?.message ?? e), activations: [] };
    }
    if (typeof text !== "string")
      return { ...t, verdict: "unreadable", reason: "script is not a .gd source file", activations: [] };
    return { ...t, ...auditScript(text, { autoload: t.kind === "autoload" }) };
  });
  const bad = audited.filter(
    (a) => a.verdict === "unguarded" || (a.verdict === "unreadable" && a.kind === "autoload"),
  );
  const n = audited.filter((a) => a.kind === "autoload").length;
  return {
    ok: bad.length === 0,
    autoloads: audited,
    reason: bad.length
      ? `${bad.length} entry point(s) can drive the game on a bare launch: ` +
        bad
          .map((a) =>
            a.verdict === "unreadable"
              ? `${a.name} (unreadable: ${a.reason})`
              : `${a.name} (${a.unguarded.map((u) => `${u.entry}: ${u.activation}`).join(", ")})`,
          )
          .join("; ")
      : `${n} autoload(s) + ${audited.length - n} main-scene script(s) audited: all inert or command-line guarded on a bare launch`,
  };
}

// ── 2. The behavioural check ─────────────────────────────────────────────────

// Fraction of pixels whose RGB differs from the reference frame by more than `epsilon` on any
// channel. Magnitude alone cannot separate "a small element animated hard" from "the whole
// screen became a different screen"; area can.
export function changedAreaFraction(a, b, epsilon = 8) {
  if (a.width !== b.width || a.height !== b.height)
    throw new Error(`frame size mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  const n = a.width * a.height;
  let changed = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (
      Math.abs(a.data[o] - b.data[o]) > epsilon ||
      Math.abs(a.data[o + 1] - b.data[o + 1]) > epsilon ||
      Math.abs(a.data[o + 2] - b.data[o + 2]) > epsilon
    )
      changed++;
  }
  return changed / n;
}

// The three thresholds, and what each one is FOR:
//   divergence — the picture is materially different from where it started (mean abs RGB delta)
//   area       — the difference is BROAD, not one animating widget
//   returnEps  — it never came back: an idle loop revisits its starting frame, autoplay does not
export const IDLE_DEFAULTS = { divergence: 2.0, area: 0.02, returnEps: 0.5, epsilon: 8 };

// Pure over decoded frames. frames[0] is the reference — the caller is responsible for having
// let the boot transition settle before it was taken (`--settle`), because a splash fading
// into a menu is a legitimate un-returning divergence and would otherwise read as autoplay.
export function idleVerdict(frames, opts = {}) {
  const { divergence: dT, area: aT, returnEps, epsilon } = { ...IDLE_DEFAULTS, ...opts };
  if (frames.length < 2)
    return { verdict: "unverified", reason: `need at least 2 frames, got ${frames.length}` };
  const first = frames[0];
  const divergence = frames.slice(1).map((f) => frameDelta(first, f));
  const area = frames.slice(1).map((f) => changedAreaFraction(first, f, epsilon));
  const finalDiv = divergence.at(-1);
  const finalArea = area.at(-1);
  const returned = Math.min(...divergence) < returnEps;
  const selfDriving = finalDiv >= dT && finalArea >= aT && !returned;
  const pct = (x) => `${(x * 100).toFixed(2)}%`;
  return {
    verdict: selfDriving ? "self-driving" : "player-driven",
    ok: !selfDriving,
    divergence: divergence.map((d) => Number(d.toFixed(3))),
    changedArea: area.map((x) => Number(x.toFixed(5))),
    returnedToOrigin: returned,
    frames: frames.length,
    reason: selfDriving
      ? `the game drove ITSELF with zero input: ${pct(finalArea)} of the screen permanently ` +
        `changed (mean delta ${finalDiv.toFixed(2)} >= ${dT}, area >= ${pct(aT)}) and it never ` +
        `returned to the frame it started on. Pressing Play must give the player the game, not a driver.`
      : returned
        ? `player-driven: the screen moved but returned to its starting frame (min divergence ` +
          `${Math.min(...divergence).toFixed(2)} < ${returnEps}) — bounded idle animation, not progression`
        : `player-driven: no permanent broad change with zero input (final delta ` +
          `${finalDiv.toFixed(2)} < ${dT} or area ${pct(finalArea)} < ${pct(aT)})`,
  };
}

// ── 3. The runner ────────────────────────────────────────────────────────────

// Launch the REAL main scene with no input and judge the burst. Injectable capture so the
// runner is testable without an engine.
export async function runBehavioural({
  projectDir,
  godotBin,
  scene,
  burst = 8,
  intervalFrames = 30,
  settleFrames = 30,
  captureFn,
  decodeFn = (p) => decodePng(readFileSync(p)),
  opts = {},
}) {
  const cap = await captureFn({
    godotBin,
    projectDir,
    scene,
    label: "player-driven-idle",
    afterFrames: settleFrames,
    burst,
    burstInterval: intervalFrames,
    extraArgs: [],
    timeoutMs: 120000,
  });
  if (cap.status !== "ok" || !(cap.pngPaths?.length >= 2))
    return {
      verdict: "unverified",
      ok: false,
      reason: `idle burst did not produce a frame set (status ${cap.status}${cap.error ? `: ${cap.error}` : ""}) — ` +
        `an unverified launch is never a pass`,
      capture: cap,
    };
  const abs = cap.pngPaths.map((p) => path.resolve(projectDir, p));
  const v = idleVerdict(abs.map(decodeFn), opts);
  return { ...v, ok: v.verdict === "player-driven", pngPaths: abs, settleFrames, intervalFrames };
}

// ── CLI ──────────────────────────────────────────────────────────────────────
// The CLI driver (argv, engine-switched static audit, behavioural check, record) lives in
// player-driven-cli.mjs (300-line cap); it statically imports this module, so the entry guard reaches
// it by dynamic import to avoid a cycle.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  import("./player-driven-cli.mjs").then((m) => m.runCli(process.argv.slice(2)));
}
