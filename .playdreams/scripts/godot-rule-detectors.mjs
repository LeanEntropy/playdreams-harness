// The PURE detectors behind godot-decidable-rules.mjs — the RTL/locale family. Split out (like the
// web pair's web-rule-detectors.mjs) so the rules core stays an adapter: scope, message shaping,
// the block/warn contract and the CLI. No I/O here except through the injectable readers the
// callers pass in, so every detector unit-tests without touching disk.
//
// WHY these rules exist, verified against the engine source rather than folklore — Godot 4.6+:
//   * TranslationServer::setup() (core/string/translation_server.cpp) seeds the APPLICATION locale
//     from `internationalization/locale/test` if non-empty, else from OS::get_locale(). No debug
//     guard, no "only in the editor": a shipped build takes the DEVICE locale.
//   * `internationalization/rendering/root_node_layout_direction` defaults to 0, and
//     Control::is_layout_rtl() / Window::is_layout_rtl() read 0 as
//     `TS->is_locale_right_to_left(_get_locale())` (scene/gui/control.cpp; the static is installed by
//     scene/register_scene_types.cpp). 1 = LTR, 2 = RTL, 3 = system locale.
//   * Object::_get_locale() (core/object/object.cpp) returns TranslationServer::get_locale() —
//     the RAW app locale, with NO "is a translation loaded" filter. The class-reference wording
//     ("only if a valid translation file is loaded") does not hold: an English-only project with
//     zero translations mirrors every Control on a Hebrew or Arabic device.
// That is a production bug no English screenshot can reveal, which is why it is a check.
import nodeFs from "node:fs";
import { join } from "node:path";

export const slash = (p) => String(p ?? "").replaceAll("\\", "/");

// Godot's OWN RTL language set — TextServerAdvanced::_is_locale_right_to_left() matches the
// language subtag before `_` against exactly this list. Mirroring anything else would disagree
// with the engine.
export const RTL_LANGS = new Set(["ar", "dv", "he", "fa", "ff", "ku", "ur"]);

const LAYOUT_DIR_KEY = "internationalization/rendering/root_node_layout_direction";
const FORCE_RTL_KEY = "internationalization/rendering/force_right_to_left_layout_direction";
const LOCALE_TEST_KEY = "internationalization/locale/test";
const TRANSLATIONS_KEY = "internationalization/locale/translations";
const SET_LOCALE = /\bTranslationServer\s*\.\s*set_locale\s*\(/;
// A RUNTIME pin of the root window's direction — the same trade-off as the project setting, reached
// through code instead. Deliberately anchored to the ROOT: `some_control.layout_direction = …` is a
// per-node declaration (a gameplay layer opting out of mirroring, say) and pins nothing app-wide, so
// matching a bare `.layout_direction =` would call a correct local decision an app-level fix.
const ROOT_DIR_PIN =
  /(?:get_tree\(\)\s*\.\s*(?:root|get_root\(\))|get_window\(\))\s*\.\s*(?:set_layout_direction\s*\(|layout_direction\s*=)/;

const unquote = (v) => {
  const s = String(v ?? "").trim();
  return /^".*"$/.test(s) ? s.slice(1, -1) : s;
};
const lineAt = (src, index) => src.slice(0, index).split("\n").length;

// ── project.godot parsing ─────────────────────────────────────────────────────────────────
// Godot splits a setting path across the section header and the key: `[internationalization]` +
// `rendering/root_node_layout_direction=1` is ONE setting. Rejoin them so callers use full paths.
export function parseProjectGodot(text) {
  const settings = new Map();
  const autoloads = [];
  let section = "";
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith(";")) continue;
    const sec = /^\[([^\]]+)\]$/.exec(t);
    if (sec) {
      section = sec[1].trim();
      continue;
    }
    const eq = t.indexOf("=");
    if (eq < 0) continue;
    const key = t.slice(0, eq).trim();
    const value = t.slice(eq + 1).trim();
    if (section === "autoload") {
      // `Name="*res://x.gd"` — the `*` prefix is what makes it a live singleton; without it the
      // entry is DISABLED and never runs, so it can never be the pin.
      const m = /^"?(\*?)(res:\/\/.+?)"?$/.exec(value);
      autoloads.push({ name: key, path: m ? m[2] : null, enabled: Boolean(m && m[1] === "*") });
      continue;
    }
    settings.set(section ? `${section}/${key}` : key, value);
  }
  return { settings, autoloads };
}

// The locales a project actually declares, read off the translation resource names Godot itself
// keys on (`game.he.translation`, `ui.ar.po`).
export function declaredLocales(settings) {
  const out = [];
  for (const m of String(settings.get(TRANSLATIONS_KEY) ?? "").matchAll(/"([^"]+)"/g)) {
    const parts = (m[1].split("/").pop() ?? "").split(".");
    if (parts.length >= 3) out.push(parts[parts.length - 2]);
  }
  return out;
}

export const declaresRtlLocale = (settings) =>
  declaredLocales(settings).some((l) => RTL_LANGS.has(String(l).split(/[-_]/)[0].toLowerCase()));

// ── GDScript comment/string strippers ─────────────────────────────────────────────────────
// Two tiers, both preserving offsets and line numbers exactly:
//   stripComments(src)  — `#` comments blanked, string literals INTACT.
//   stripNonCode(src)   — comments AND string contents blanked.
// Both are needed. R4 keys on the tweened property NAME, which is itself a string literal
// (`"size:x"`), so blanking strings would make it undetectable; R5 and the R1 seam scan must NOT
// see code that only exists inside a string. Character-by-character; no regex can do this right —
// in particular a `#` inside a string is not a comment, which is why the string branch runs even
// when its contents are kept.
function strip(src, blankStrings) {
  const s = String(src ?? "");
  const keep = (c) => (c === "\n" ? "\n" : " ");
  const body = (c) => (blankStrings ? keep(c) : c);
  let out = "";
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "#") {
      out += " ";
      i += 1;
      while (i < s.length && s[i] !== "\n") out += keep(s[i++]);
      continue;
    }
    const tri = s.slice(i, i + 3);
    if (tri === '"""' || tri === "'''") {
      out += blankStrings ? "   " : tri;
      i += 3;
      while (i < s.length && s.slice(i, i + 3) !== tri) out += body(s[i++]);
      if (i < s.length) out += blankStrings ? "   " : tri;
      i += 3;
      continue;
    }
    if (c === '"' || c === "'") {
      out += c;
      i += 1;
      while (i < s.length && s[i] !== c && s[i] !== "\n") {
        const step = s[i] === "\\" ? 2 : 1;
        out += step === 2 ? (blankStrings ? "  " : s.slice(i, i + 2)) : body(s[i]);
        i += step;
      }
      if (i < s.length && s[i] === c) out += c;
      i += 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

export const stripComments = (src) => strip(src, false);
export const stripNonCode = (src) => strip(src, true);

// ── rules 1 + 2: is the app locale pinned? ────────────────────────────────────────────────
// The whole production bug in one yes/no question. `readScript(resPath)` resolves an autoload's
// `res://` path and MUST throw when it cannot — an unreadable autoload means we cannot prove the
// pin is absent, and the rule then stays silent.
// THE FORMS A REAL FIX ACTUALLY TAKES. A project that hit this bug in production fixed it in
// whatever shape suited its code, and a check that recognises only one shape cries wolf at a project
// that is already correct — which is how checks get ignored. Recognised as a PIN:
//   * an enabled autoload calling TranslationServer.set_locale()      (the localization seam)
//   * an enabled autoload pinning the ROOT window's layout_direction  (runtime, same trade-off
//     as the project setting — reported as such, not as a violation)
//   * internationalization/locale/test, or root_node_layout_direction = 1/2 (project settings)
//
// AND WHERE IT CANNOT BE DECIDED, IT SAYS SO. A pin in ordinary game code — `main.gd::_ready()`, a
// boot scene — is a real fix, but whether it runs BEFORE the first Control resolves its direction is
// a reachability question no static reader can answer. Asserting a violation there would be wrong;
// staying silent would hide a pin that genuinely runs too late. So it is a THIRD outcome,
// `rtl-locale-pin-unproven`, which reports what was found and what could not be determined.
// `scanScripts()` supplies the project's .gd tree as [{file, text}]; omit it and the rule behaves
// exactly as before (no tree, no third state) rather than guessing from a single file.
export function localePinFindings(
  projectText,
  { readScript = () => null, scanScripts = null } = {},
) {
  const { settings, autoloads } = parseProjectGodot(projectText);
  // A project that ships an RTL translation WANTS mirroring. Pinning LTR there would be the bug.
  if (declaresRtlLocale(settings)) return [];

  const dir = Number.parseInt(unquote(settings.get(LAYOUT_DIR_KEY) ?? ""), 10);
  const dirPinned = dir === 1 || dir === 2;
  const forcedRtl = unquote(settings.get(FORCE_RTL_KEY) ?? "") === "true";
  // `locale/test` is NOT editor-only: "This setting also applies to the exported project"
  // (ProjectSettings.xml), and TranslationServer::setup() reads it before OS::get_locale().
  const localeTest = unquote(settings.get(LOCALE_TEST_KEY) ?? "");

  let seam = false;
  let unresolved = false;
  let autoloadRootPin = null;
  const autoloadPaths = new Set();
  for (const a of autoloads) {
    if (!a.enabled || !a.path) continue;
    if (!a.path.endsWith(".gd")) {
      unresolved = true; // a .tscn autoload — the pin could live in its script; unknowable here
      continue;
    }
    autoloadPaths.add(a.path.replace(/^res:\/\//, ""));
    let src = null;
    try {
      src = readScript(a.path);
    } catch {
      src = null;
    }
    if (typeof src !== "string") {
      unresolved = true;
      continue;
    }
    const code = stripNonCode(src);
    if (SET_LOCALE.test(code)) {
      seam = true;
      break;
    }
    // An autoload runs before the first scene, so a root pin here DOES take effect — it is a real
    // fix, just the direction-not-locale one, and it gets that rule rather than a false "unpinned".
    if (autoloadRootPin == null && ROOT_DIR_PIN.test(code)) autoloadRootPin = a.path;
  }

  if (seam || localeTest) return [];
  if (unresolved) return []; // FAIL OPEN — absence of the seam was not provable
  if (dirPinned || forcedRtl)
    return [{ rule: "rtl-pin-is-setting-not-seam", value: forcedRtl ? "forced RTL" : `${dir}` }];
  if (autoloadRootPin)
    return [
      { rule: "rtl-pin-is-setting-not-seam", value: `root layout_direction in ${autoloadRootPin}` },
    ];

  // Nothing pins it at a place we can prove runs first. Before calling that a violation, look for a
  // pin anywhere else in the project's own code — if one exists, the honest answer is "I cannot tell
  // whether this runs early enough", not "you are broken".
  const elsewhere = scanScripts ? rootPinsInScripts(scanScripts, autoloadPaths) : [];
  if (elsewhere.length) return [{ rule: "rtl-locale-pin-unproven", sites: elsewhere }];
  return [{ rule: "rtl-locale-pin" }];
}

// Pins found in code that is NOT an enabled autoload — real fixes whose ORDERING is not decidable.
// Autoload scripts are excluded because they were already judged above on stronger evidence.
function rootPinsInScripts(scanScripts, autoloadPaths) {
  let files = [];
  try {
    files = scanScripts() ?? [];
  } catch {
    return [];
  }
  const sites = [];
  for (const f of files) {
    const rel = slash(f?.file ?? "");
    if ([...autoloadPaths].some((p) => rel.endsWith(slash(p)))) continue;
    let code = "";
    try {
      code = stripNonCode(f?.text ?? "");
    } catch {
      continue;
    }
    for (const re of [SET_LOCALE, ROOT_DIR_PIN]) {
      const m = re.exec(code);
      if (m)
        sites.push({
          file: rel,
          line: lineAt(code, m.index),
          kind: re === SET_LOCALE ? "TranslationServer.set_locale()" : "root layout_direction",
        });
    }
    if (sites.length >= 5) break; // enough to make the point; the operator reads the code anyway
  }
  return sites;
}

// ── rule 4: an ANIMATED `size` ────────────────────────────────────────────────────────────
// The double-mirror bug: writing `size` re-derives the node's offsets from an already-mirrored
// position and mirrors it a second time, so a progress fill escapes its track and grows from the
// wrong end.
//
// SCOPE — deliberately narrow, and calibrated against the shipped starter games. Only the ANIMATED
// form is decidable: `tween_property(x, "size…")` is by construction a per-frame, progress-driven
// size write, which is what double-mirrors. A bare `x.size = …` is NOT included: measured over the
// seven bundled Godot templates it was 5 findings out of 6 wrong — every one a construction-time
// `bar.size = Vector2(CARD_W, 56.0)` sizing a decorative title Panel. Separating "sized once at
// build" from "updated as progress changes" needs reachability this cannot see, so that half is
// DOCTRINE (coding-standards.md § Right-to-left layout), not a check. With this scope the seven
// templates and their 84 tween_property calls produce zero findings.
//
// Two tiers, and the split matters. The CALL is matched on stripNonCode source, so a
// `tween_property(...)` written inside a string or docstring is never a finding. The property NAME
// is then read out of stripComments source at the SAME offset — both strippers preserve offsets
// exactly, so the blanked `"      "` and the real `"size:x"` sit at the same index.
export function fillSizeFindings(path, codeNoStrings, code = codeNoStrings) {
  if (!slash(path).endsWith(".gd")) return [];
  const out = [];
  for (const m of codeNoStrings.matchAll(/tween_property\s*\(\s*([^,]+?)\s*,\s*"/g)) {
    if (!/^size(?::[xy])?"/.test(code.slice(m.index + m[0].length))) continue;
    out.push({
      line: lineAt(codeNoStrings, m.index),
      text: `tween_property(${m[1].trim()}, "size…")`,
    });
  }
  return out;
}

// ── rule 5: hand-rolled BiDi ──────────────────────────────────────────────────────────────
// Godot's TextServer does BiDi shaping. Reversing a string that reaches a `text` property is always
// wrong — it double-reverses under a real RTL locale and mangles mixed-direction runs everywhere.
export function stringReverseFindings(path, code) {
  if (!slash(path).endsWith(".gd")) return [];
  const out = [];
  code.split("\n").forEach((line, i) => {
    if (/\breverse\s*\(\s*\)/.test(line) && /\.\s*text\b/.test(line))
      out.push({ line: i + 1, text: line.trim().slice(0, 90) });
  });
  return out;
}

// ── rule 7: the invariant is locked by a test (CLI scan only) ─────────────────────────────
// Only meaningful once a pin EXISTS: "you fixed it, now keep it fixed". No tests tree at all →
// silent, because nagging a project with no suite for one specific test is noise.
//
// Trees that are never the game's own source: engine/VCS caches, third-party addons, and the
// harness's own files (`.playdreams`, the vendored `_bmad`, and `harness-dev`, which holds template
// game trees that belong to no project).
const SKIP_DIRS = new Set([
  ".git",
  ".godot",
  ".playdreams",
  "_bmad",
  "addons",
  "harness-dev",
  "node_modules",
]);

export function walkGd(dir, fsLike, out, budget) {
  if (out.length >= budget) return out;
  let entries = [];
  try {
    entries = fsLike.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (out.length >= budget) break;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walkGd(join(dir, e.name), fsLike, out, budget);
    } else if (e.name.endsWith(".gd")) out.push(join(dir, e.name));
  }
  return out;
}

export function rtlTestFindings(gameRoot, { fsLike = nodeFs } = {}) {
  const files = [];
  for (const d of ["tests", "test"]) walkGd(join(gameRoot, d), fsLike, files, 400);
  if (!files.length) return []; // no suite to look in — fail open
  for (const f of files) {
    try {
      if (/\bis_layout_rtl\s*\(/.test(fsLike.readFileSync(f, "utf8"))) return [];
    } catch {
      return []; // an unreadable test file means absence is unprovable
    }
  }
  return [{ rule: "rtl-regression-test", count: files.length }];
}
