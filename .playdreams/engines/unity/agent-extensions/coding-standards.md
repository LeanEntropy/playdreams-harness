# Unity 6 — C# coding standards

Read before writing C# for a Unity project (the Unity analog of the Godot style guide). Depth
peers: `_unity-performance-patterns.md` (perf), `_unity-shader-guide.md` (shaders),
`_unity-ui.md`/`_unity-ui-generation.md` (UI), `_unity-mcp-workflow.md` (editor driving).
Vendored deep references (`unity-skills/`, a pinned Scenario snapshot): `scenario-unity-architecture`,
`scenario-unity-gameplay`, `scenario-unity-animation`, `scenario-unity-world-building`,
`scenario-unity-pipeline-automation`, `scenario-unity-web`, `scenario-unity-expert` (batch mode, CLI,
editor driving). Open the one that matches the task; where they differ, the harness rules here win.

## Project layout

- Game code under `Assets/Scripts/` partitioned by domain (`Gameplay/`, `Systems/`, `UI/`,
  `Data/`), not by type ("Managers/", "Helpers/" grab-bags rot).
- One `MonoBehaviour` per file, file named after the class. Non-Unity plain C# (sim/rules/math)
  goes in its own folder AND its own asmdef so it compiles without UnityEngine and unit-tests fast.
- Use assembly definitions (`.asmdef`) per layer: `Game.Core` (no UnityEngine where possible),
  `Game.Unity` (MonoBehaviours), `Game.Tests`. Keeps compile times and boundaries sane.
- Scenes: one boot scene (composition root) + one scene per screen/level family; prefabs are the
  unit of reuse — a repeated hierarchy that isn't a prefab is a bug waiting to fork.

## C# style

- Naming: `PascalCase` types/methods/properties, `camelCase` locals/params, `_camelCase` private
  fields, `SCREAMING_CASE` only for true constants of primitive type.
- `[SerializeField] private` over `public` fields for inspector-exposed state; expose behavior
  through methods/properties, not public mutable fields.
- Prefer explicit types where the type isn't obvious from the right-hand side; `var` is fine for
  `new` expressions and LINQ-free obvious cases.
- Nullability: Unity object lifetime makes `?.` on `UnityEngine.Object` a trap — a destroyed
  object is not `null` to `?.`/`??` (they bypass the overloaded `==`). Use `if (obj != null)` /
  `if (obj)` on Unity objects, reserve `?.` for plain C# types.
- No LINQ, closures, or string concatenation in per-frame code (see performance patterns).
- Events: C# `event Action<...>` for code-to-code; UnityEvents only where designer wiring in the
  inspector is the point. Always unsubscribe in `OnDisable`/`OnDestroy` (leaked handlers on
  destroyed objects throw later).

## Lifecycle & architecture

- `MonoBehaviour` lifecycle: `Awake` → `OnEnable` → `Start` → `Update`/`FixedUpdate` →
  `OnDisable` → `OnDestroy`. Don't assume cross-object `Awake` ordering; wire dependencies in
  `Start`, via the boot scene's composition root, or explicit injection — never
  `FindObjectOfType` sprinkled through gameplay.
- Singletons: at most a thin service locator initialized in the boot scene; a `static Instance`
  set in `Awake` is acceptable for true engine-wide services (audio, save) — guard duplicate
  instances, and remember statics reset on domain reload.
- Game rules live in plain C# (testable, engine-free); MonoBehaviours are adapters (input in,
  state out to renderers/UI). This is what makes NUnit EditMode tests cheap.
- Physics in `FixedUpdate`, input sampling in `Update`, camera follow in `LateUpdate`.
  Time-scale-independent UI uses `Time.unscaledDeltaTime`.
- Coroutines for simple sequenced behavior; `async/await` (Awaitable in Unity 6) for IO-shaped
  waits — but remember play-mode exit does not cancel pending `async` continuations: guard with
  `destroyCancellationToken`.

## Serialization & data

- Tuning data in `ScriptableObject` assets (the Unity analog of "config lands in data files, not
  code constants"); runtime save state through a plain serializable model — never serialize
  MonoBehaviours as save data.
- `[SerializeField]` only what the inspector genuinely tunes; everything else stays private-plain.
  Renaming a serialized field silently drops its data — use `[FormerlySerializedAs]` on renames.
- JSON: `JsonUtility` for simple flat models; anything polymorphic/dictionary-shaped needs a real
  serializer decision recorded in the tech design.

## The only proof of compile is the Unity console

- **"0 console errors" is the compile gate** — surfaced through the Unity MCP (`cli.mjs refresh` →
  `wait-for-ready` → `cli.mjs console-errors`; the wrapper picks the tool the installed plugin
  lists), *not* a standalone linter. A C# LSP (OmniSharp/Roslyn off the generated `.sln`)
  is for navigation only; Unity's defines/asmdefs make the editor console authoritative.
- After any edit: refresh assets → `wait-for-ready` (a domain reload happens) → read console.
  Full workflow: `_unity-mcp-workflow.md`; the `unity-validate` skill wraps it.

## Gotchas

- **Static fields reset on domain reload / recompile** — never rely on statics surviving a
  recompile or a play-mode enter/exit (and with Enter Play Mode Options' domain-reload-off, the
  OPPOSITE bites: statics survive play sessions — reset them explicitly in a boot hook).
- **Destroyed-but-not-null:** see the nullability rule above — `?.` on a destroyed Unity object
  skips the fake-null check and "works" until it explodes.
- `Instantiate` of a prefab reference at runtime copies the asset — pooling rules apply
  (`_unity-performance-patterns.md`).
- The MCP bridges a **running editor**; if the editor is closed or mid-reload, calls fail — wait
  for ready rather than retrying in a tight loop.
- UI system choice follows the decision matrix in `_unity-ui.md` (UI Toolkit by default; UGUI on a
  matrix trigger; otherwise keep the project's existing system, `config.unityUiSystem`) — don't mix
  systems inside one screen.

## Web/security

- The web-export forbidden-API rules in `security-guardrails.md` are Godot-specific; for Unity
  WebGL builds apply the equivalent care (no arbitrary process/file/network escape from the
  sandbox; no secrets in the build).
