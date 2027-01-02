// Pure engine detection for an arbitrary project directory. Used by onboard.mjs (and reusable by
// /select-engine). Markers: Godot `project.godot` (config_version 5 = 4.x, 4 = 3.x; features carry the
// exact version); Unity `ProjectSettings/ProjectVersion.txt` (m_EditorVersion 6000.* = Unity 6, 7000.* = 7, 2022.* = legacy-2022) + `Assets/`;
// Unreal `*.uproject`; Web `package.json` with `phaser` or `three` in dependencies/devDependencies
// (version = the framework name; native-engine markers always take precedence over this generic one).
// Takes an injectable `fsLike` so it's testable with a fake fs. No external deps.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { pathToFileURL } from "node:url";
import { normalizeUnityEditorVersion } from "./lib/engine-version.mjs";

const SUPPORTED = new Set(["godot", "unity", "web"]);

// THE PLACEMENT MARKERS: the files whose presence MAKES a directory an engine project
// root. Same knowledge detectEngine() matches on below, named once so the placement
// gate and doctor cannot drift from detection.
//
// Deliberately narrow — one-per-project manifest files, not content directories.
// `Assets/` and `src/` are engine content and are written constantly; gating them
// would trade a real defect for a stream of false blocks. A marker, by contrast, is
// created exactly once, at the moment the project root is decided, which is the only
// moment placement is actually being chosen.
export const ENGINE_MARKERS = Object.freeze({
  godot: ["project.godot"],
  unity: [
    "ProjectSettings/ProjectVersion.txt",
    "ProjectSettings/ProjectSettings.asset",
    "Packages/manifest.json",
  ],
  // CONDITIONAL — see markerMatches(). A bare package.json is the most common file in
  // any repo (tooling, CI, a docs site); only one that DECLARES phaser/three is an
  // engine project root, which is exactly detectEngine()'s own criterion.
  web: ["package.json"],
});

// Does a package.json body declare the web engine? The web marker's content predicate.
// Unparseable/absent content is NOT a declaration — fail open.
export function declaresWebEngine(content) {
  try {
    const pkg = JSON.parse(String(content ?? ""));
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    return Boolean(deps.phaser || deps.three);
  } catch {
    return false;
  }
}

// Is `rel` (a forward-slashed path relative to the project root) an engine-project
// marker for `engine`? `content` is the body the write would produce, needed only by
// the conditional web marker. Returns the matched marker name, or null.
export function markerMatches(engine, rel, content = "") {
  const markers = ENGINE_MARKERS[engine];
  if (!markers) return null;
  const path = String(rel ?? "").replaceAll("\\", "/");
  for (const marker of markers) {
    if (path !== marker && !path.endsWith(`/${marker}`)) continue;
    if (engine === "web" && marker === "package.json" && !declaresWebEngine(content)) continue;
    return marker;
  }
  return null;
}

// The harness's empty starter project.godot: an explicit empty main scene (Godot itself drops the line
// when a game has none). Its version is a placeholder, not a decision about a game.
export const isNewGameSeed = (projectGodot) =>
  /^run\/main_scene=""[ \t]*\r?$/m.test(String(projectGodot ?? ""));

// engine is one of the harness's supported engines (Godot/Unity/Web). Unreal/unknown → false.
export function isSupportedEngine(engine) {
  return SUPPORTED.has(engine);
}

// Detect the engine of `dir`. Returns { engine, version, confidence: 'high'|'medium'|'none', markers[] }.
export function detectEngine(fsLike, dir) {
  const base = String(dir).replace(/[\\/]+$/, "");
  const at = (rel) => `${base}/${rel}`;
  const exists = (rel) => {
    try {
      return fsLike.existsSync(at(rel));
    } catch {
      return false;
    }
  };
  const read = (rel) => {
    try {
      return fsLike.readFileSync(at(rel), "utf8");
    } catch {
      return "";
    }
  };
  const markers = [];

  // --- Godot ---
  if (exists("project.godot")) {
    markers.push("project.godot");
    const txt = read("project.godot");
    const cfg = (txt.match(/config_version\s*=\s*(\d+)/) || [])[1];
    let version = "unknown";
    const feat = txt.match(/config\/features\s*=\s*PackedStringArray\(([^)]*)\)/);
    if (feat) {
      const v = feat[1].match(/"(\d+\.\d+)"/);
      if (v) version = v[1];
    }
    if (version === "unknown" && cfg === "5") version = "4.x";
    if (version === "unknown" && cfg === "4") version = "3.x";
    return { engine: "godot", version, confidence: cfg ? "high" : "medium", markers };
  }

  // --- Unity ---
  if (exists("ProjectSettings/ProjectVersion.txt")) {
    markers.push("ProjectSettings/ProjectVersion.txt");
    if (exists("Assets")) markers.push("Assets/");
    const ev =
      (read("ProjectSettings/ProjectVersion.txt").match(/m_EditorVersion:\s*([0-9][^\s]*)/) ||
        [])[1] || "";
    const ed = normalizeUnityEditorVersion(ev);
    const version = ed ? ed.key : ev || "unknown";
    return {
      engine: "unity",
      version,
      ...(ed ? { editorVersion: ed.editorVersion, minor: ed.minor } : {}),
      confidence: ev ? "high" : "medium",
      markers,
    };
  }

  // --- Unreal ---
  try {
    const up = fsLike.readdirSync(base).find((e) => /\.uproject$/i.test(e));
    if (up) {
      markers.push(up);
      return { engine: "unreal", version: "unknown", confidence: "high", markers };
    }
  } catch {
    /* dir unreadable */
  }

  // --- Web (Phaser / three.js) ---
  if (exists("package.json")) {
    try {
      const pkg = JSON.parse(read("package.json"));
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (deps.phaser || deps.three) {
        markers.push("package.json");
        if (deps.phaser) markers.push("phaser");
        if (deps.three) markers.push("three");
        return {
          engine: "web",
          version: deps.phaser ? "phaser" : "three",
          confidence: "high",
          markers,
        };
      }
    } catch {
      /* unreadable/invalid package.json */
    }
  }

  return { engine: "unknown", version: "unknown", confidence: "none", markers };
}

// ── NESTED projects: an existing repo whose game sits one or two levels down ──────
// (`repo/game/project.godot`, `repo/client/unity/Assets`). Never a dependency/VCS tree, a dot dir
// (`.git`, `.worktrees`, `.claude`, `.godot`), the harness's own dirs, or engine build output; and
// never below a project already found (a Godot project's nested demo is not a second game).
const NESTED_SKIP = new Set([
  "node_modules",
  "_bmad",
  "harness-dev",
  "worktrees",
  "Library",
  "Temp",
  "obj",
  "Logs",
  "Build",
  "Builds",
  "dist",
]);

export function findNestedEngineProjects(fsLike, dir, { maxDepth = 2 } = {}) {
  const base = String(dir).replace(/[/]+$/, "");
  const found = [];
  const walk = (rel, depth) => {
    let names;
    try {
      names = fsLike.readdirSync(rel ? `${base}/${rel}` : base);
    } catch {
      return; // not a directory, or unreadable
    }
    for (const entry of [...names].map((n) => (typeof n === "string" ? n : n.name)).sort()) {
      if (entry.startsWith(".") || NESTED_SKIP.has(entry)) continue;
      const childRel = rel ? `${rel}/${entry}` : entry;
      const d = detectEngine(fsLike, `${base}/${childRel}`);
      if (d.engine !== "unknown") found.push({ dir: childRel, ...d });
      else if (depth < maxDepth) walk(childRel, depth + 1);
    }
  };
  walk("", 1);
  return found;
}

// Where is the game? The root marker wins (repo-root); else exactly ONE nested project is the
// answer (subdir); several are NEVER guessed between (ambiguous: the caller lists them and asks for
// --game-dir). `engine` narrows to one engine (a forced --engine).
export function locateGame(fsLike, dir, { engine } = {}) {
  const root = detectEngine(fsLike, dir);
  if (root.engine !== "unknown" && (!engine || root.engine === engine))
    return { mode: "repo-root", gameDir: ".", detection: root };
  const candidates = findNestedEngineProjects(fsLike, dir).filter(
    (c) => !engine || c.engine === engine,
  );
  if (candidates.length === 1) {
    const { dir: gameDir, ...detection } = candidates[0];
    return { mode: "subdir", gameDir, detection };
  }
  return candidates.length ? { mode: "ambiguous", candidates } : { mode: "none" };
}

// onboard.mjs: several engine projects below the root: never guess. The lines to print, ending in the exact command.
export function ambiguousGameMessage(target, candidates) {
  return [
    `[onboard] Found ${candidates.length} engine projects below ${target} — not guessing which is the game:`,
    ...candidates.map((c) => `  ${c.dir}  (${c.engine} ${c.version})`),
    "[onboard] Re-run naming the game directory, e.g.:",
    `  node .playdreams/scripts/onboard.mjs ${target} --game-dir ${candidates[0].dir}`,
  ];
}

// CLI: engine-detect.mjs <dir>  -> prints the detection as JSON.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] || ".";
  console.log(JSON.stringify(detectEngine(nodeFs, dir)));
}
