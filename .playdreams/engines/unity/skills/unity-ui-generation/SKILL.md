---
name: unity-ui-generation
description: Generate Unity 6 UI (UGUI or UI Toolkit) from a resolved ui-spec.json via deterministic emitters. Use once a screen's ui-spec.json exists (from ui-concept-generation or ui-resolve.mjs) and needs to become real engine UI.
globs: ["**/docs/ui/specs/**", "**/*.uxml", "**/*.uss"]
---

# Unity UI Generation

The Unity analog of `godot-ui-generation`. Turns a resolved, engine-tailored ui-spec (from
`ui-resolve --engine unity`) into a Unity screen with a **deterministic emitter**, then runtime-gates it.
Unity supports BOTH UI systems, chosen per project via `config.json.unityUiSystem` (`ugui` |
`uitoolkit`) — set by the decision matrix in `_unity-ui.md` when a project has no choice yet;
`ui-resolve` already compiled the spec for that system (node_type = UGUI/UITK types).

## When to Use
- A resolved ui-spec exists for a Unity project and you need the actual screen built
- Regenerating after a Figma/HTML round-trip edit (`figma-ui-compose` / `ui-mockup-edit` → re-resolve → here)
- Engine is `unity` (the Godot analog is `godot-ui-generation`)

## Prerequisites
1. `config.json.engine == "unity"` and `unityUiSystem` set (`/select-engine unity`)
2. A resolved spec at `docs/ui/specs/<screen>.json` (run `ui-resolve --engine unity` first)
3. The Ivan Murzak Unity MCP reachable (`_unity-preflight.md`) — for the editor build + validate/capture

## Steps

1. **Pick the system, then resolve.** If `config.unityUiSystem` is already set, use it. If not, apply
   the decision matrix in `_unity-ui.md` (default UI Toolkit; UGUI when the screen is Animation-Clip/
   Timeline-driven, needs serialized `UnityEvent`s, or is authored in the Scene view; otherwise keep
   the project's existing system) and pass the result explicitly:
   `node .playdreams/scripts/ui-resolve.mjs --root . --engine unity --ui-system ugui|uitoolkit`
   (omit `--ui-system` only when `config.unityUiSystem` is already the answer the matrix would give).

2. **Emit** (deterministic; writes under the Unity project = `config.unityProjectDir`):
   - **UGUI:** `node .playdreams/scripts/emit-unity-ugui.mjs docs/ui/specs/<screen>.json --root .`
     → `Assets/Editor/PlayDreams/Build_<Screen>.cs` (editor builder) + `Assets/UI/PlayDreams/<Screen>Controller.cs`.
   - **UI Toolkit:** `node .playdreams/scripts/emit-unity-uitoolkit.mjs docs/ui/specs/<screen>.json --root .`
     → `Assets/UI/PlayDreams/<screen>.uxml` + `<screen>.uss` + `<Screen>Controller.cs`.

   Every node NAME is the element id, so the controller wires by name (UGUI `Find`, UITK `root.Q<T>(id)`).
   The emitter scans the spec for interactive elements and wires each — `needs-handler` from a round-trip
   is just the agent's hint about what is NEW to give game behavior to.

3. **Build the prefab / wire the document (via the unity MCP):**
   - **UGUI:** refresh assets, then run menu `PlayDreams/UI/Build <screen>` (or `script-execute`
     `Build_<Screen>.Build`) → writes `Assets/UI/PlayDreams/<Screen>.prefab` (controller already attached).
   - **UI Toolkit:** add a `UIDocument` to a GameObject with `sourceAsset = <screen>.uxml` and attach
     `<Screen>Controller` (the `[RequireComponent(typeof(UIDocument))]` enforces the pairing).

4. **Verify (the runtime gates):** `unity-validate` (0 console errors = compile truth) → `unity-playmode-smoke`
   → `unity-capture` → hand the PNG to Jen for a verdict vs `art-direction.json`. **Capture a code-built UI
   prefab in an ISOLATED scene** (a throwaway scene with just a Camera + EventSystem + the instantiated
   prefab, in play mode), then restore the prior scene — the game's main scene often renders black in edit
   mode (no UI-drawing camera), and booting it overlays the whole game over the screen under test.
   **Mobile targets:** before building, `node .playdreams/scripts/mobile-ui-check.mjs spec <spec>`
   (it reads the targets from scope-state and finds `SafeAreaFitter`, `scenario-unity-mobile`, on the
   prefab or a prefab/scene nesting it — no flag; UI Toolkit screens get the band check);
   doctrine `_mobile-ui.md`.

## Notes / limits
- Emit rules + the semantic→Unity node tables: `engines/unity/agent-extensions/_unity-ui-generation.md`.
- **UGUI** can't do rounded corners / drop shadows without a sprite, so token `corner_radius`/`shadow` are
  dropped (use a 9-slice sprite style for those). **UI Toolkit** has no `box-shadow`, so token shadows are
  dropped there too; `corner_radius`/`border` map cleanly to USS.
- Wire game behavior to the controller's `public event Action <id>_<signal>` members — never edit generated
  files; edit the design system and re-emit.
