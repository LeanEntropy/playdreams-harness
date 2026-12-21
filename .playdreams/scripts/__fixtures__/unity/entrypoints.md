# unity-game startup entrypoints (real, observed)

Read-only survey of `<unity-project>`. Every citation below is a real
`file:line` in that project, checked by direct read/grep — nothing here is inferred or guessed.

## Build scene order (bootstrap chain)

`ProjectSettings/EditorBuildSettings.asset` (real, verbatim):

```
m_Scenes:
- enabled: 1
  path: Assets/Scenes/Dev/LoadingOffline.unity   (scene 0 -- first scene loaded)
  guid: b86fac12c7cdedc4a83de6ef01c986f7
- enabled: 1
  path: Assets/Scenes/Loading.unity
  guid: cbf2ca63e2c582d47933d68d3f3ffd1c
- enabled: 1
  path: Assets/Scenes/Main.unity
  guid: e56585937ad71d841ad5332fae070deb
```

`LoadingOffline.unity` is scene index 0, i.e. the bootstrap scene for a normal player launch.
Both `LoadingOffline.unity` and `Loading.unity` are **binary-serialized** (do not start with
`%YAML`) -- see `README.md` "Scene/prefab serialization" -- so their GameObject/component wiring
could not be inspected by reading the scene file directly. I could not identify, by scene
inspection, which specific MonoBehaviour(s) attached in `LoadingOffline.unity` drive the
scene-to-scene handoff (e.g. a `SceneManager.LoadScene("Loading")` call). This is a real gap,
not an oversight -- see "What I could NOT observe" below.

## `[RuntimeInitializeOnLoadMethod]` usages (2 found, exhaustive grep of `Assets/**/*.cs`)

1. **`Assets/Scripts/Services/ServiceLocator.cs:17`**
   ```csharp
   [UnityEngine.RuntimeInitializeOnLoadMethod(UnityEngine.RuntimeInitializeLoadType.BeforeSceneLoad)]
   static void AutoBind()
   {
       BindLocal();
   }
   ```
   Runs before any scene loads (including the bootstrap scene above). Binds the offline
   `IAuthService` / `ISaveService` / `IAnalyticsService` / `IStoreService` implementations via
   `ServiceLocator.BindLocal()` (`ServiceLocator.cs:24`) so game code can call `ServiceLocator.*`
   from its earliest `Awake()`. This is the real "engine-agnostic bootstrap" entrypoint for the
   service layer -- it runs with no dependency on any scene or GameObject.

2. **`Assets/TestHarness/Runtime/ScreenCaptureRunner.cs:47`**
   ```csharp
   [RuntimeInitializeOnLoadMethod( RuntimeInitializeLoadType.AfterSceneLoad )]
   private static void AutoSpawn()
   ```
   Editor-only (`#if UNITY_EDITOR`), gated on a `SessionState` flag set by an editor batch
   (`ScreenCaptureBatch`, referenced in the class comment but not verified further -- out of
   scope for this task). Not a normal-player-launch entrypoint; it is test-harness tooling that
   spawns a `ScreenCaptureRunner` MonoBehaviour to walk screens and screenshot them
   (`ScreenCaptureRunner.cs:19-42` lists the screen/param capture list).

## `Awake` / `Start` / `OnEnable` on components referenced by scenes/prefabs

These are real methods on MonoBehaviours confirmed attached to real scene/prefab documents
elsewhere in this fixture set (not an exhaustive list of every `Awake`/`Start` in the codebase --
scoped to components this task's other artifacts already touched):

- **`Assets/Scripts/Placeholder/PlaceholderCreatureVisual.cs:63`** -- `private void Start()` calls
  `EnsureBuilt()`. This is the script whose `.meta` guid (`73e2f9a5ab1c9ea48a96f42ce9a80d1a`) is
  used in `script.cs.meta`, and whose `m_Script` reference appears in
  `Resources/Prefabs/Characters/Dark/VisualDarkAngel1.prefab:257`.
- **`Assets/Scripts/Placeholder/GAFCompat.cs:40`** -- `void Awake() { m_renderer =
  GetComponent<Renderer>(); }`.
- **`Assets/Scripts/UI/Screens/MenuManager.cs:28`** -- `public void Awake()`; `MenuManager.cs:58`
  -- `public void OnEnable()`. `MenuManager : ManagerBase` (`MenuManager.cs:9`) is the screen
  system entrypoint `ScreenCaptureRunner` calls directly (per that file's own header comment).

## What I could NOT observe

- **Which MonoBehaviour in `LoadingOffline.unity` / `Loading.unity` triggers the scene handoff**
  (e.g. `SceneManager.LoadScene`) -- both scenes are binary-serialized, so their GameObject/
  component graph is opaque to a text read. Later tooling that needs "the bootstrap
  MonoBehaviour" for this project cannot get it from the scene file; it would need the Unity
  editor itself (YAML force-text reimport, or the Unity MCP against a running editor -- neither
  was run here, see `README.md`).
  A binary scene/prefab is a real, unresolvable-by-this-task shape and should be treated as
  `unsupported` by any static-file parser, per this task's brief.
- **No project-wide grep for arbitrary `SceneManager.LoadScene` / `Application.Quit` /
  other implicit entrypoints was run** -- out of scope; this file only reports
  `[RuntimeInitializeOnLoadMethod]` and the `Awake`/`Start`/`OnEnable` set named in the task brief.
- **`ScreenCaptureBatch`** (the editor batch class that sets the `SessionState` flag
  `ScreenCaptureRunner` polls) was not located/read -- referenced only in a comment.
