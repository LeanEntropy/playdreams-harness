# 3D Character Studio v0.170.0

This is a stock Art Studio tab in PlayDreams, after Sprites. It includes the Face editor, browser modules, server routes, MCP handlers, schemas, headless Blender scripts, the Godot and Unity runtime, fixtures and tests. Character data and job state stay in the project.

## What to explore

Choose a library model to open the viewer. Overview covers model details, outfits and hand loadouts. Animation covers playback, blending and events. Face previews available shapes and supports expressions, clips and local capture. Parts handles labels, selections and change requests. Rig covers skeleton mapping, weights, edits and spring previews. Sources traces revisions. Export checks the target profile and publishes to the game. Game look appears in a project with a studio extension and holds the settings of the game's own effects. Settings shows the destination, the local jobs toggle and the parts palette.

Bones, sockets and items rotate with a Blender-style gizmo. It has red, green and blue axis rings, a white view ring and a trackball. Press R to rotate, then X, Y or Z to lock an axis.

The 20 tools are grouped below. See [MCP](mcp/README.md) for the contracts.

- Library and lineage use `char_list`, `char_show`, `char_validate` and `char_lineage`.
- Drafts and jobs use `char_draft`, `char_job`, `char_job_status`, `char_job_cancel` and `char_job_review`.
- Selections and requests use `char_select`, `char_request` and `char_request_status`.
- Face uses `char_face_info`, `char_face_pose` and `char_face_clip`.
- Publishing uses `char_publish`. It waits for the owner's approval card in the studio.
- Game look uses `char_extensions` and, in Unity and Godot projects, `char_extension_preview`. They are listed only when the project has a studio extension.
- External sourcing uses `char_sketchfab_search` and `char_sketchfab_import`. They are listed only when the project's `.env` holds `SKETCHFAB_API_KEY`. Downloads stay behind approval.

Every page write has a matching `char_` tool. Jen holds the `char` grant, and each write records her as the actor.

## Engines

Publishing writes a v2 manifest. It carries sockets, loadouts, items, springs, face data and the saved values of studio extensions. Install the engine runtime into the game with `node .playdreams/scripts/characters-engine.mjs install`. It copies the Godot addon or the Unity package. `check` reports whether the installed copy is current.

The engine proofs publish a character into a scratch project and drive it in the real engine:

- Godot: `node .playdreams/scripts/characters-godot-proof.mjs --character <id>`. It finds Godot through `GODOT_BIN`.
- Unity: `node .playdreams/scripts/characters-unity-proof.mjs --character <id>`. It finds Unity through `UNITY_EDITOR` or Unity Hub.

Both proofs passed every check: Godot 4.8 (10 checks) and Unity 6000.7 (10 checks, with the package's own EditMode and PlayMode tests). See [INTEGRATION.md](INTEGRATION.md#engine-runtime-and-proofs).

The proofs also cover extension values. With `--old-runtime v1.211.0` they import the same manifest with that release's runtime.

## Tests

Run from the project root. The first command also works without a harness.

```sh
node --test .playdreams/studio-plugins/characters/tests/
node .playdreams/studio-plugins/characters/pack.mjs
```

`plugin.json` pins every executable file by SHA-256. When you change one, update its pin to the hash of the committed LF bytes. The pins are a release check (`tests/index.test.mjs`), not a startup check. The harness protects the folder through its stock hashes: an update keeps an edited file and saves the new version as `<file>.harness-new`.

## Recommendations for the harness devs

Measured on a project with 32k registry records, 4.1k shown:
- `gallery/facets` still costs about 5 s of main-thread time per call (`refreshIndex` with `assetDeps` hashing and `scanCheckout`, `classifyLocation`/`excludedByPolicy` per record). The page polls it during a scan, so each poll stalls every other request including page shells. Memoise facets per registry rev, policy and git answer, and move `refreshIndex` to the scan worker.
- `companion.css` `@import`s Google Fonts, which blocks first paint (0.5 to 2 s cold). Self-host the two fonts or load them with a non-blocking link.

## Open items

- P5f-1 awaits part labels, expression ratings, walk and run reviews and a consented ten-second webcam take on a real character.
- P5f-2 still needs the full 52-shape face. Controls depend on the selected model's morph targets.
- No eye-atlas store exists yet, so publishing gathers no eye atlas. The engines read one when a manifest carries it.
- Live Sketchfab approval remains pending.
- The rotation gizmo is done. Engine verification is in the Godot and Unity proof reports.
