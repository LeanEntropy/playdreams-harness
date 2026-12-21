// The DECIDABLE Godot rules, made structural instead of prose (doctrine #8). Godot sibling of
// .playdreams/hooks/web-decidable-rules.mjs, and the same shape: the pure detectors live in
// godot-rule-detectors.mjs and are re-exported here so a caller (and the test) has ONE import
// surface, while this file owns scope, message shaping, the block/warn contract and the CLI.
//
//   rtl-locale-pin              WARN  nothing pins the app locale -> the app follows the DEVICE locale
//   rtl-locale-pin-unproven     ????  a pin EXISTS in game code, but its boot ordering is not decidable
//   rtl-pin-is-setting-not-seam WARN  the layout direction is pinned, but not the locale
//   rtl-fill-size-write         WARN  a Control's `size` ANIMATED instead of its anchor offset
//   rtl-manual-string-reverse   WARN  hand-rolled BiDi (reverse() on displayed text)
//   rtl-regression-test         WARN  the pin exists but no test locks it (CLI scan only)
//   + the engine-API family in godot-rule-detectors-api.mjs (reduce-animation-int-truthiness,
//     json-parse-string-tolerant-loader, tscn-node-export-without-node_paths — .tscn CLI scan only)
//
// Every rule is ADVISORY — `decide` never returns { block: true }. Fails open throughout: each
// detector call is wrapped, and an exception (or anything unresolvable) yields NO finding rather
// than a spurious complaint. The engine-behaviour rationale is in godot-rule-detectors.mjs.
//
// WIRED BY: the Godot `validate` skill (step 4) and the CLI below. `decide` is exported in the
// PreToolUse shape so the pretool dispatcher can route to it as a write-time advisory too.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveGameRoot } from "./game-dir.mjs";
import {
  fillSizeFindings,
  localePinFindings,
  rtlTestFindings,
  slash,
  stringReverseFindings,
  stripComments,
  stripNonCode,
  walkGd,
} from "./godot-rule-detectors.mjs";
import {
  API_RULES,
  jsonParseStringFindings,
  reduceAnimationFindings,
  tscnNodePathFindings,
  walkTscn,
} from "./godot-rule-detectors-api.mjs";

export {
  declaredLocales,
  declaresRtlLocale,
  fillSizeFindings,
  localePinFindings,
  parseProjectGodot,
  RTL_LANGS,
  rtlTestFindings,
  slash,
  stringReverseFindings,
  stripComments,
  stripNonCode,
} from "./godot-rule-detectors.mjs";
export {
  jsonParseStringFindings,
  reduceAnimationFindings,
  tscnNodePathFindings,
} from "./godot-rule-detectors-api.mjs";

const guard = (fn) => {
  try {
    return fn() ?? [];
  } catch {
    return [];
  }
};

// ── messages ──────────────────────────────────────────────────────────────────────────────
export const RULES = {
  "rtl-locale-pin": () =>
    "WARN (rtl-locale-pin): nothing pins the application locale, so it follows the DEVICE locale.\n" +
    "  Godot seeds the app locale from OS::get_locale() at startup even with ZERO translations, and\n" +
    "  root_node_layout_direction defaults to 0 (= from the app locale). On a Hebrew or Arabic device\n" +
    "  every Control mirrors — anchors, tray order, progress fills, close buttons — in an English-only\n" +
    "  game. No English screenshot can show this, which is why it is checked and not looked at.\n" +
    "  Fix (preferred, keeps the localization seam): a FIRST autoload whose _init() calls\n" +
    '  TranslationServer.set_locale("en"). Alternatives that also satisfy this rule:\n' +
    "  internationalization/locale/test, or root_node_layout_direction = 1 (LTR).\n" +
    "  See coding-standards.md § Right-to-left layout.",
  "rtl-locale-pin-unproven": (f) =>
    "UNDETERMINED (rtl-locale-pin-unproven): no locale pin runs at a place this can prove is early\n" +
    "  enough — but the project DOES pin one, in ordinary game code:\n" +
    (f[0].sites ?? []).map((s) => `    ${s.file}:${s.line}  ${s.kind}`).join("\n") +
    "\n  So this is NOT a claim that the game mirrors on a Hebrew device. What could not be determined\n" +
    "  is ORDERING: a Control resolves its layout direction when it enters the tree, so a pin in\n" +
    "  _ready() of a scene that is not the first thing built may run after some Controls already\n" +
    "  mirrored. Reachability is not readable from source, so this reports rather than accuses.\n" +
    "  Settle it in one of two ways — move the pin into a FIRST autoload's _init(), which is provably\n" +
    '  before any scene exists; or add a GUT test that forces locale "he" and asserts every screen\n' +
    "  still reports is_layout_rtl() == false. Either turns this line off honestly.",
  "rtl-pin-is-setting-not-seam": (f) =>
    `WARN (rtl-pin-is-setting-not-seam): the layout DIRECTION is pinned (${f[0].value}) but the app LOCALE is not.\n` +
    "  This does stop the mirroring, so it is defensible — but it is a constant someone must find and\n" +
    "  rip out the day a real language selector ships, and it silently freezes menus LTR forever.\n" +
    '  Prefer pinning the locale (TranslationServer.set_locale("en") in a first autoload\'s _init())\n' +
    "  and declaring LTR only on the layers with fixed spatial semantics (board / tray / HUD).",
  "rtl-fill-size-write": (f) =>
    `WARN (rtl-fill-size-write): ${f.length} tween(s) animating a Control's \`size\` — ${f
      .slice(0, 4)
      .map((x) => `${x.text} at line ${x.line}`)
      .join(", ")}${f.length > 4 ? ", ..." : ""}.\n` +
    "  An animated `size` re-derives the node's offsets from an already-mirrored position and mirrors\n" +
    "  it a SECOND time — a progress fill escapes its track and grows from the wrong end under RTL.\n" +
    "  Make the fill a CHILD of the track, anchor it to the leading edge, and tween `offset_right`.\n" +
    "  ADVISORY: a deliberately resizing panel is a legitimate use — confirm before changing it.",
  "rtl-manual-string-reverse": (f) =>
    `WARN (rtl-manual-string-reverse): reverse() on a value that reaches a \`text\` property — ${f
      .slice(0, 3)
      .map((x) => `line ${x.line}`)
      .join(", ")}.\n` +
    "  Godot's TextServer already does BiDi shaping. Hand-rolling it double-reverses under a real RTL\n" +
    "  locale and mangles mixed-direction runs everywhere. Delete the reversal; set `text` directly,\n" +
    "  and use Control.text_direction / TextServer if a specific run needs forcing.",
  "rtl-regression-test": (f) =>
    `WARN (rtl-regression-test): the locale pin exists, but none of the ${f[0].count} test script(s) call is_layout_rtl().\n` +
    "  An unlocked invariant regresses silently — someone 'simplifies' the pin away and nothing fails.\n" +
    "  Add a GUT test asserting: boot locale is the pinned one and root.is_layout_rtl() is false; forcing\n" +
    '  locale "he" DOES flip root.is_layout_rtl() to true (proves the seam is still live); and every\n' +
    "  gameplay Control still reports is_layout_rtl() == false under that forced locale.",
  ...API_RULES,
};

const shape = (findings) => findings.map((f) => RULES[f.rule]([f]) ?? "").filter(Boolean);

// The two per-file content rules, each paired with the stripper tier it needs. One place, so the
// hook adapter and the project scan can never drift on which source a detector is fed.
const contentRules = (raw) => {
  const kept = guard(() => [stripComments(raw)])[0] ?? "";
  const blanked = guard(() => [stripNonCode(raw)])[0] ?? "";
  return [
    ["rtl-fill-size-write", (p) => fillSizeFindings(p, blanked, kept)],
    ["rtl-manual-string-reverse", (p) => stringReverseFindings(p, blanked)],
    ["reduce-animation-int-truthiness", (p) => reduceAnimationFindings(p, blanked)],
    ["json-parse-string-tolerant-loader", (p) => jsonParseStringFindings(p, blanked)],
  ];
};

// ── the write-time adapter (hook-shaped, matching web-decidable-rules.decide) ─────────────
// Advisory only: it never returns { block: true }. Scoped to the two payloads that can decide
// something cheaply — a full project.godot Write, and any .gd content. A .tscn is deliberately NOT
// covered: it would force a disk walk on the hot path to say something the CLI scan says better.
export function decide(payload, opts = {}) {
  const fsLike = opts.fsLike ?? nodeFs;
  const ti = payload?.tool_input ?? {};
  const path = slash(ti.file_path ?? "");
  const raw = ti.content ?? ti.new_string ?? "";
  if (!path || !raw) return { block: false };
  const warns = [];

  // Write only: an Edit carries a fragment, and half a project.godot cannot answer "is it pinned?".
  if (basename(path) === "project.godot" && payload?.tool_name === "Write") {
    const dir = dirname(path);
    const readScript = (res) =>
      fsLike.readFileSync(join(dir, res.replace(/^res:\/\//, "")), "utf8");
    // Same lazy tree scan the CLI uses, and for the same reason: without it this path would warn
    // "nothing pins the locale" at a project whose pin lives in game code. Rare event (a whole
    // project.godot Write), and it only walks when every cheaper answer came back negative.
    const scanScripts = () =>
      walkGd(dir, fsLike, [], 2000).map((file) => {
        try {
          return { file: slash(file), text: fsLike.readFileSync(file, "utf8") };
        } catch {
          return { file: slash(file), text: "" };
        }
      });
    warns.push(...guard(() => shape(localePinFindings(raw, { readScript, scanScripts }))));
  }
  if (path.endsWith(".gd")) {
    for (const [rule, detect] of contentRules(raw)) {
      const found = guard(() => detect(path));
      if (found.length) warns.push(guard(() => [RULES[rule](found)])[0] ?? "");
    }
  }
  const text = warns.filter(Boolean).join("\n\n");
  return text ? { block: false, warn: true, reason: text } : { block: false };
}

// ── the project scan (the CLI's real job) ─────────────────────────────────────────────────
export function scanProject(root = ".", { fsLike = nodeFs } = {}) {
  let gameRoot = root;
  try {
    gameRoot = resolveGameRoot(root, fsLike.readFileSync);
  } catch {
    gameRoot = root;
  }
  const projectFile = join(gameRoot, "project.godot");
  let text = null;
  try {
    text = fsLike.readFileSync(projectFile, "utf8");
  } catch {
    return { ok: true, skipped: `no project.godot under ${slash(gameRoot)}`, findings: [] };
  }
  // A project.godot with no `config_version=` is not a bootable Godot 4 project (coding-standards
  // § project.godot Rules: 4.x crashes without it) — a stub or a fixture. Nothing to say about the
  // locale of something that does not run, so skip rather than warn.
  if (!/^\s*config_version\s*=/m.test(text))
    return { ok: true, skipped: `${slash(projectFile)} has no config_version`, findings: [] };

  const readScript = (res) =>
    fsLike.readFileSync(join(gameRoot, res.replace(/^res:\/\//, "")), "utf8");
  // LAZY on purpose: it only runs when nothing else answered "pinned", so the common (correct)
  // project never pays for a second walk of its script tree.
  const scanScripts = () =>
    walkGd(gameRoot, fsLike, [], 2000).map((file) => {
      try {
        return { file: slash(file), text: fsLike.readFileSync(file, "utf8") };
      } catch {
        return { file: slash(file), text: "" };
      }
    });
  const findings = [...guard(() => localePinFindings(text, { readScript, scanScripts }))];
  // The regression-test nag is only useful once a pin is ESTABLISHED. When there is no pin, or when
  // the pin's ordering is unproven, the pin itself is the finding and a second line about tests is
  // noise — the unproven message already names the test that would settle it.
  if (!findings.some((f) => f.rule === "rtl-locale-pin" || f.rule === "rtl-locale-pin-unproven"))
    findings.push(...guard(() => rtlTestFindings(gameRoot, { fsLike })));

  for (const file of walkGd(gameRoot, fsLike, [], 2000)) {
    let raw = "";
    try {
      raw = fsLike.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const rel = slash(file);
    for (const [rule, detect] of contentRules(raw))
      for (const f of guard(() => detect(rel))) findings.push({ ...f, rule, file: rel });
  }
  // .tscn: CLI scan only (the write-time adapter would need a project-root walk on the hot path).
  for (const file of walkTscn(gameRoot, fsLike)) {
    const rel = slash(file);
    const raw = guard(() => [fsLike.readFileSync(file, "utf8")])[0] ?? "";
    for (const f of guard(() => tscnNodePathFindings(rel, raw, { readScript })))
      findings.push({ ...f, rule: "tscn-node-export-without-node_paths", file: rel });
  }
  return { ok: findings.length === 0, project: slash(projectFile), findings };
}

// ── CLI: godot-decidable-rules.mjs [--project <dir>] [--json] ─────────────────────────────
// exit 0 = clean or skipped (not a Godot project), 1 = findings, 2 = bad usage. Every finding is
// ADVISORY severity; the exit code exists so a caller can notice them, not to fail a build.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  let root = ".";
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json") json = true;
    else if (argv[i] === "--project") {
      root = argv[++i] ?? "";
      if (!root) {
        process.stderr.write("godot-decidable-rules: --project needs a directory\n");
        process.exit(2);
      }
    } else {
      process.stderr.write(
        `godot-decidable-rules: unknown argument "${argv[i]}"\nusage: godot-decidable-rules.mjs [--project <dir>] [--json]\n`,
      );
      process.exit(2);
    }
  }
  const result = scanProject(root);
  if (json) console.log(JSON.stringify(result, null, 2));
  else if (result.skipped) console.log(`[godot-decidable-rules] skipped: ${result.skipped}`);
  else if (result.ok) console.log(`[godot-decidable-rules] clean: ${result.project}`);
  else {
    const byRule = new Map();
    for (const f of result.findings) byRule.set(f.rule, [...(byRule.get(f.rule) ?? []), f]);
    for (const [rule, fs] of byRule) {
      console.log(RULES[rule](fs));
      for (const f of fs) if (f.file) console.log(`    ${f.file}:${f.line}`);
      console.log("");
    }
  }
  process.exit(result.ok ? 0 : 1);
}
