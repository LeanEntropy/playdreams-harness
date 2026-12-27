// player-driven-unity — the Unity static half of the player-driven gate: "pressing Play gives me the
// GAME, not a test/autoplay driver." The GDScript analogue (player-driven.mjs) audits `[autoload]`s and
// the main-scene script; here the entry points are C# MonoBehaviour lifecycle methods
// (Awake/Start/OnEnable) on any script a scene or prefab references, plus every
// `[RuntimeInitializeOnLoadMethod]` (which Unity runs with no scene or GameObject at all).
//
// CALIBRATED ON FIXTURES ONLY. No real Unity project has been run through this audit (Task 2.10 does
// that). The activation shapes are the C# analogues of the GDScript ones; anything they miss is a known
// blind spot, and the behavioural half stays authoritative.
//
// Serialization shapes are taken from a real Unity project's reality-check fixtures
// (__fixtures__/unity/): a MonoBehaviour is bound to its C# source through
// `m_Script: {fileID: 11500000, guid: <32hex>, type: 3}` in a `%YAML`-headed `.unity`/`.prefab`, and the
// guid resolves to a `.cs` through its sibling `.cs.meta` (`guid: <32hex>`). A scene/prefab that does
// NOT start with `%YAML` is binary-serialized — its wiring is opaque to a text read — and is reported
// `unsupported`, never a pass. (Known blind spot: the pinned RUNTIME_INIT_RE matches the bare
// `[RuntimeInitializeOnLoadMethod]`, not the namespaced `[UnityEngine.RuntimeInitializeOnLoadMethod]`
// form the real project also uses — Task 2.10 with a live editor closes that.)
import path from "node:path";

// The MonoBehaviour lifecycle methods Unity calls on a bare launch, the analogue of ENTRY_FUNCS.
export const ENTRY_METHODS = ["Awake", "Start", "OnEnable"];

// `[RuntimeInitializeOnLoadMethod]` — a static method Unity runs before/after scene load with no
// GameObject. It is an entry point exactly as a lifecycle method is, so it is audited the same way.
export const RUNTIME_INIT_RE = /\[\s*RuntimeInitializeOnLoadMethod\b/;

// `Environment.GetCommandLineArgs()` — the C# analogue of `OS.get_cmdline_args()`: the ONLY channel a
// plain player launch cannot accidentally carry, so it is the guard the audit accepts.
export const CMDLINE_RE_CS = /\bEnvironment\s*\.\s*GetCommandLineArgs\s*\(/;

// The activation shapes an entry point must not reach unguarded — each STRUCTURAL (a thing the code
// DOES), the C# analogues of ACTIVATIONS in player-driven.mjs.
export const ACTIVATIONS_CS = [
  {
    id: "invoke-repeating",
    re: /\bInvokeRepeating\s*\(/,
    detail: "schedules its own repeating callback, so it starts running the moment the game boots",
  },
  {
    id: "driver-coroutine",
    re: /\bStartCoroutine\s*\(/,
    detail: "starts a coroutine on the entry path — the shape an autoplay/replay driver takes",
  },
  {
    id: "synthetic-input",
    re: /\bExecuteEvents\s*\.\s*Execute\b|\b(?:InputSystem|Keyboard|Mouse|Pointer|Gamepad)\s*\.\s*\w*[Qq]ueue\w*\s*\(/,
    detail: "injects synthetic input — it is playing the game on the player's behalf",
  },
  {
    id: "driver-instantiation",
    re: /\b(?:\w+\s*\.\s*)?Instantiate\s*\(/,
    detail: "instantiates a driver/autoplay object on the entry path",
  },
];

// A C# method body, balanced-brace, starting from `fromIdx` (at or before the method's `(`). Handles a
// one-line body (`void Awake() { ...; ... }`) and a multi-line one. Returns null when there is no
// `(...) {` after `fromIdx` (e.g. an abstract/expression-bodied declaration — a `;` before the `{`).
function bodyAfter(text, fromIdx) {
  const open = text.indexOf("(", fromIdx);
  if (open === -1) return null;
  let depth = 0;
  let close = -1;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close === -1) return null;
  const brace = text.indexOf("{", close);
  if (brace === -1) return null;
  if (/;/.test(text.slice(close + 1, brace))) return null; // a `;` before the body = not a method body
  let bd = 0;
  for (let j = brace; j < text.length; j++) {
    if (text[j] === "{") bd++;
    else if (text[j] === "}" && --bd === 0) return text.slice(brace + 1, j);
  }
  return text.slice(brace + 1);
}

// The entry-point method bodies of a C# source: each Awake/Start/OnEnable declaration, plus the method
// that follows each `[RuntimeInitializeOnLoadMethod]` attribute. Returns [{ entry, body }].
function entryBodies(text) {
  const src = String(text ?? "");
  const out = [];
  for (const name of ENTRY_METHODS) {
    const decl = new RegExp(
      `(?:^|\\n)[ \\t]*(?:\\[[^\\]]*\\][ \\t\\r\\n]*)*(?:(?:public|private|protected|internal|static|virtual|override|sealed|async|unsafe|extern|new)[ \\t]+)*(?:void|IEnumerator|Task|[\\w<>\\[\\].?]+)[ \\t]+${name}[ \\t]*\\(`,
      "g",
    );
    for (const m of src.matchAll(decl)) {
      const body = bodyAfter(src, m.index);
      if (body != null) out.push({ entry: name, body });
    }
  }
  // Every method carrying the RuntimeInitializeOnLoadMethod attribute — advance past the attribute's
  // closing `]` so an attribute of the parameterised form (`[...(LoadType.X)]`) is not mistaken for the
  // method signature.
  for (const m of src.matchAll(new RegExp(RUNTIME_INIT_RE.source, "g"))) {
    const rb = src.indexOf("]", m.index);
    const body = bodyAfter(src, rb === -1 ? m.index : rb + 1);
    if (body != null) out.push({ entry: "RuntimeInitializeOnLoadMethod", body });
  }
  return out;
}

// The rule, mirrored from auditScript: an activation is GUARDED when a command-line read and a `return`
// both appear STRICTLY BEFORE it on the entry path. A body is split into ordered statement chunks (on
// `;` and newlines); the guard flags accumulate over PRIOR chunks only, so a guard on the same statement
// as its activation does not launder it — order is the whole rule.
export function auditScriptCs(text) {
  const findings = [];
  for (const { entry, body } of entryBodies(text)) {
    let sawCmdline = false;
    let sawReturn = false;
    for (const raw of String(body).split(/[;\n]/)) {
      const code = raw.replace(/\/\/.*$/, "");
      for (const a of ACTIVATIONS_CS)
        if (a.re.test(code))
          findings.push({
            entry,
            activation: a.id,
            detail: a.detail,
            line: raw.trim(),
            guarded: sawCmdline && sawReturn,
          });
      if (CMDLINE_RE_CS.test(code)) sawCmdline = true;
      if (/\breturn\b/.test(code)) sawReturn = true;
    }
  }
  const unguarded = findings.filter((f) => !f.guarded);
  return {
    activations: findings,
    unguarded,
    verdict: findings.length === 0 ? "inert" : unguarded.length ? "unguarded" : "guarded",
  };
}

// `m_Script: {fileID: 11500000, guid: <32hex>, type: 3}` — the scene/prefab → C# binding.
const M_SCRIPT_GUID_RE = /m_Script:\s*\{fileID:\s*11500000,\s*guid:\s*([0-9a-fA-F]+)/g;
// `guid: <hex>` in a `.cs.meta`.
const META_GUID_RE = /^guid:\s*([0-9a-fA-F]+)/m;

// Project-relative, forward-slashed path of `p` under `projectRoot` (both may be posix or Windows).
function relOf(projectRoot, p) {
  const norm = String(p).replaceAll("\\", "/");
  const base = String(projectRoot).replaceAll("\\", "/").replace(/\/+$/, "");
  return norm.startsWith(base + "/") ? norm.slice(base.length + 1) : norm;
}

// Every `.cs` that a scene or prefab references through its `m_Script` guid, PLUS every `.cs` that
// carries a `[RuntimeInitializeOnLoadMethod]` (referenced by nothing, run by the engine anyway). A
// `.unity`/`.prefab` that is not `%YAML`-headed is binary-serialized and reported `unsupported` — its
// wiring cannot be read, and absent evidence is never a pass. `read`/`list` are injectable for tests.
export function startupScripts({ projectRoot, read, list }) {
  const files = list().map((p) => ({ abs: p, rel: relOf(projectRoot, p) }));
  const guidToCs = new Map(); // guid -> { abs, rel } of the .cs
  for (const f of files) {
    if (!f.rel.toLowerCase().endsWith(".cs.meta")) continue;
    let guid;
    try {
      guid = String(read(f.abs)).match(META_GUID_RE)?.[1];
    } catch {
      continue;
    }
    const csRel = f.rel.replace(/\.meta$/i, "");
    const cs = files.find((g) => g.rel === csRel);
    if (guid && cs) guidToCs.set(guid.toLowerCase(), cs);
  }

  const referenced = new Set();
  const unsupported = [];
  for (const f of files) {
    if (!/\.(unity|prefab)$/i.test(f.rel)) continue;
    let text;
    try {
      text = read(f.abs);
    } catch (e) {
      unsupported.push({ file: f.rel, reason: `unreadable: ${e?.message ?? e}` });
      continue;
    }
    if (!String(text ?? "").startsWith("%YAML")) {
      unsupported.push({ file: f.rel, reason: "binary-serialized (not %YAML) — wiring is opaque" });
      continue;
    }
    for (const m of String(text).matchAll(M_SCRIPT_GUID_RE)) referenced.add(m[1].toLowerCase());
  }

  const targetsByRel = new Map();
  for (const guid of referenced) {
    const cs = guidToCs.get(guid);
    if (cs) targetsByRel.set(cs.rel, { file: cs.rel, abs: cs.abs, via: "scene-ref" });
  }
  for (const f of files) {
    if (!/\.cs$/i.test(f.rel) || /\.cs\.meta$/i.test(f.rel) || targetsByRel.has(f.rel)) continue;
    let text;
    try {
      text = read(f.abs);
    } catch {
      continue;
    }
    if (RUNTIME_INIT_RE.test(String(text)))
      targetsByRel.set(f.rel, { file: f.rel, abs: f.abs, via: "runtime-init" });
  }
  return { targets: [...targetsByRel.values()], unsupported };
}

// The whole Unity project: audit every startup script. FAILS CLOSED — `ok:false` when any target is
// unguarded OR unreadable OR any scene/prefab is `unsupported` (binary). The CLI surfaces the
// unsupported case as `unverifiable` (exit 2); an unguarded/unreadable one is a hard fail (exit 1).
export function auditUnityProject({ projectRoot, read, list }) {
  const { targets, unsupported } = startupScripts({ projectRoot, read, list });
  const audited = targets.map((t) => {
    let text;
    try {
      text = read(t.abs);
    } catch (e) {
      return {
        ...t,
        verdict: "unreadable",
        reason: String(e?.message ?? e),
        activations: [],
        unguarded: [],
      };
    }
    if (typeof text !== "string")
      return {
        ...t,
        verdict: "unreadable",
        reason: "script is not a .cs source",
        activations: [],
        unguarded: [],
      };
    return { ...t, ...auditScriptCs(text) };
  });
  const bad = audited.filter((a) => a.verdict === "unguarded" || a.verdict === "unreadable");
  const ok = bad.length === 0 && unsupported.length === 0;
  const parts = [];
  if (bad.length)
    parts.push(
      `${bad.length} startup script(s) can drive the game on a bare launch: ` +
        bad
          .map((a) =>
            a.verdict === "unreadable"
              ? `${a.file} (unreadable: ${a.reason})`
              : `${a.file} (${a.unguarded.map((u) => `${u.entry}: ${u.activation}`).join(", ")})`,
          )
          .join("; "),
    );
  if (unsupported.length)
    parts.push(
      `${unsupported.length} binary/unreadable scene or prefab(s) cannot be audited: ${unsupported
        .map((u) => u.file)
        .join(", ")}`,
    );
  return {
    ok,
    autoloads: audited,
    unsupported,
    reason: parts.length
      ? parts.join(" | ")
      : `${audited.length} startup script(s) audited: all inert or command-line guarded on a bare launch`,
  };
}

// A recursive disk walk of a Unity project for the CLI (the tests inject `list`/`read` instead). Returns
// absolute file paths, skipping the engine + harness directories the reference adapter already names.
export function listProjectFiles(projectRoot, { readdirSync, statSync, skipRe }) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!skipRe.test(e.name)) walk(full);
      } else if (e.isFile()) {
        out.push(full);
      }
    }
  };
  walk(projectRoot);
  return out;
}
