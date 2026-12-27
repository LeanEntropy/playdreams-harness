# 3D Character Studio integration

## Local development

1. The tab ships with the harness under `.playdreams/studio-plugins/characters`. No patch or install step is needed. Preserve LF endings. Work from the project root.
2. Run `node --test .playdreams/studio-plugins/characters/tests/`.
3. Open the Art Studio and select 3D Character Studio after Sprites, or navigate to `/art-studio/characters?id=<id>&pane=anim`. Reload and check that the query survives. The host builds the studio_navigate schema from the reducer.
   If a model reports a missing runtime, choose **Set up viewer**. The host fetches the pinned view group and any missing base groups. This needs network access once. The tab polls and reloads when done.
4. Run `node .playdreams/studio-plugins/characters/pack.mjs` to build a ZIP under the package's dist directory. Add release files explicitly in pack.mjs.

## Engine runtime and proofs

Publishing writes manifest schema version 2. Both importers still read version 1. A v2 character entry may carry sockets, loadouts (free, carry or reserved), a default loadout, springs, face clips, an eye atlas and a head offset. Items carry a revision, a digest-named GLB path, a SHA-256 and their licence. Units are metres, glTF axes, Y up. Publishing gathers the saved sockets, loadouts, items, springs, face clips and Game look values. No eye-atlas store exists yet.

Publishing runs only after approval. In Export, **Publish to game** is the owner's own click. Jen's `char_publish` shows a $0 approval card in the studio and publishes only after the owner approves it. The manifest entry records the approval ID. A destination manifest that moved since the card is refused.

Install the engine runtime into the game:

```sh
node .playdreams/scripts/characters-engine.mjs install [--engine godot|unity] [--dry-run] [--force]
node .playdreams/scripts/characters-engine.mjs check
```

- Godot: the addon goes to `<gameDir>/addons/playdreams_characters`. `PlayDreamsCharacterLoadout` adds one socket per manifest socket and swaps loadouts. `PlayDreamsCharacterSprings` builds a SpringBoneSimulator3D from the springs.
- Unity: the package goes to `<unityProject>/Packages/com.playdreams.characters`. `CharacterLoadout` applies loadouts. `CharacterSpring` runs the studio's spring solver at a fixed 120 Hz.
- Install is idempotent. An edited installed file is kept unless `--force`. Files are compared with LF line endings, so a git checkout with CRLF is no edit, and an updated file keeps the endings it had. `check` exits pass, fail or absent.

The proofs publish a character into a scratch project under the project tmp dir and drive it in the real engine. The game is never written. A missing engine is `unverifiable`, never a pass.

```sh
node .playdreams/scripts/characters-godot-proof.mjs --character <id> [--old-runtime v1.211.0] [--keep] [--report <json>]
node .playdreams/scripts/characters-unity-proof.mjs --character <id> [--old-runtime v1.211.0] [--keep] [--report <json>]
```

Set `GODOT_BIN` in the project `.env` so the harness finds Godot. Unity comes from `UNITY_EDITOR` or the newest Unity Hub install. Recorded results: Godot 4.8 passed all 10 checks (import, digest refusal, skeleton, body clips, face clip, head offset, eye atlas, socket, loadout, springs). Unity 6000.7 passed all 10 checks, including the package's own EditMode and PlayMode tests. The proofs now also check that a game reads the values of studio extensions: an exported Godot game reads them from the manifest after a publish that changed only values, and Unity reads them from the catalog. `--old-runtime v1.211.0` adds a check that this release's runtime (0.169.0) imports the same manifest. A checkout without the tag reports `unverifiable`.

## Rotation gizmo

Rig → Test pose, the socket editor and item placement rotate with a Blender-style gizmo. It has red, green and blue axis rings, a white view ring and a trackball. Press R to rotate freely, then X, Y or Z to lock an axis. A second press uses the local axis and a third frees it. Ctrl snaps to 5 degrees and Shift moves finely. Type a number for an exact angle. Enter or a click commits. Esc or right-click cancels and restores the start exactly. Move still uses the translate handles.

## Expression review

On a revision with matching ARKit shapes, choose Face → Review expressions. Select each preset and rate it at the fixed 6.3 m shore view. Use Download ratings before switching models or reloading. The CSV includes unrated presets and the channels available on this head. Drafts lack revision metadata. This labelled preview uses studio lighting and does not replace blind walk and run reviews. Run faceSmoke with compare set to "review" on a disposable patched host with a local Hope copy to check the controls and download.

## Host contract and trust

The host lists the stock plugin folder in project-tabs.mjs. The harness stock hashes cover it like any shipped file, so an update never overwrites a file you edited: yours stays and the new version is saved beside it as `<file>.harness-new`, or both are merged when that is certain. A linked file is refused. The current tab tables are static. Keep the nav, reducer, shell and parity metadata in sync until the host can generate them from plugin.json.

plugin.json pins every executable file by SHA-256. When changing one, update its pin to the hash of the committed LF bytes. The pins are a release check: tests/index.test.mjs compares them, the host does not, and an edited file never stops the studio from starting. The one runtime use is a local Blender job, which refuses a blender/*.py that does not match its pin. Treat the whole checkout as trusted and protect it from concurrent writes.

plugin.json and plugin.mjs must come from one release: the host does start-up checks between them and refuses an action plugin.json does not list. So when an update keeps your edited copy of either one, it also holds back the other, pack.mjs, the server, mcp and client code, the schemas and the Blender scripts (the character-studio groups in template-manifest.json). Merge your edit into the new entry file, delete its `.harness-new`, and run the updater with --resolve to let the rest in. An edited file that is not one of these two holds back only files that cannot work with it. Going back to a release that does not protect this folder (v1.211.0 or older) stops before any write while a file here is edited.

Only the selected shell imports the client. The browser receives mount({ root, apiFetch, fetchModel }) and uses the existing session. The host exposes exact allowlisted assets and gates GET /api/art-studio/plugin/characters/library through checkRequest. It supplies register(ctx) with auth, a scoped GET and POST registry, session ticket helpers and an absolute paths.characters rooted at art/characters under the host repoRoot. See server/host-contract.mjs for the remaining capabilities. By default only the jumper outfit draft can be written. Paid actions remain disabled. Provide absolute character, job and export roots through ctx.paths. Publishing runs only behind the approval described in [Engine runtime and proofs](#engine-runtime-and-proofs).

## Export preview

Open a character with pane=export or select Export. Authenticated GET export-preview requires id, rev and sha (raw hex). POST job-preview takes the same job ID and generation as job-model and checks the actor-owned baked bytes. Both reuse the profile checks without requiring export roots. Neither path issues approvals or writes to the game project.

The preview checks GLB compatibility only. It reports maximum influences, morph count, texture formats and bone name collisions. Unsupported skin hierarchies block preview, including the original fox fixture. The viewer accepts embedded PNG and JPEG only. Convert KTX2 before loading. The profile selector never changes the publication target.

## Browser regression

From a host-side test, inject the patched sprite-studio-mount.mjs handlePrivateRequest, STUDIO_UI_ACTIONS as actions, the studio-reducer.js module as reducer, an absolute repoRoot, a captures directory and a headless Playwright Chrome browser into `smoke({ handlePrivateRequest, actions, reducer, repoRoot, captures, browser })` from harness-patch/smoke.mjs. It opens a temporary loopback listener and uses an ephemeral test session. Close the browser in the caller. No user session or host restart is required.

`smoke({ checkProject:true })` also checks a real project. repoRoot must then be the development project with Hope (animated, `r0-legacy`, seven clips, masks, nine Tripo tasks), Stag (an approved quadruped concept with its six recorded source steps) and the fox, with their registry history (`.playdreams/var/art/registry`) and a web game under `prototypes/`. The library shows four portraits, and the art-direction palette needs a swatch named Lagoon. Use a copy of the project: the check opens the tab with a real session. Another biped is not enough. Without the flag, the playback and switching checks are skipped.

`layoutSmoke({ page, url, captures, root })` from harness-patch/layout-smoke.mjs checks the layout, play bar, views, drafts, unsaved edits, Save image, Sketchfab and Game look. It needs no real character: `layoutProject(root)` seeds a disposable project. `page` needs a session and an open chat panel, and `url` is the Characters page. extension-smoke.mjs runs hostile and broken effects against the closed frame.

## Read-only seed data

Each project directory under ctx.paths.characters uses a lowercase slug matching character.json id. Supply character.json and an optional preview.webp (VP8 or VP8X, at most 256 KiB and 1536 px per axis). For workspaceRev r0-legacy, add revs/r0-legacy/rev.json and model.glb in the same revision folder. Use only trusted local files. See schemas/. Inspection verifies SHA-256 and caches validated facts for up to 64 hashes. Missing records produce an empty library. Pass checkProject: true to smoke for the five-card development dataset with Hope, Stag and the [CC0 fox](fixtures/README.md).

## Local preview

The shell supplies the three.js 0.187 import map and fetchModel(path, ticket, signal). Install the host viewer runtime through Gallery before testing. No runtime is bundled. The browser loads the viewer only on selecting a model.

Under /api/art-studio/plugin/characters, POST ticket?id=...&rev=...&sha=... with an empty JSON object requests read access. Supply the lowercase hex SHA-256 from the library without its prefix. GET model?id=...&rev=... requires X-Project-Ticket as well as session authentication. The patch delegates signing and expiry to art-gallery-stream, with a character and revision binding and the file digest. Both handlers verify the current revision and file bytes. Authorized clients receive the full GLB. Tickets confer no write permission.

The initial profile allows a single scene, tightly packed accessors, triangle meshes, embedded JPEG or PNG, and linear or step transform clips. Limits include 32 MiB per GLB, 2 MiB for the JSON region, 16 million accessor components, one million vertices and triangles each, 512 joints, 16 textures and 16,777,216 image pixels. Image checks use headers. This is a resource check for trusted project assets only. Keep uploads disabled.

## Offline backfill

For trusted project migrations only, call backfill(ctx, step, blobs) from server/lineage.mjs with an existing character directory under ctx.paths.characters and a Map from full SHA-256 hex to Buffer. Review the step against schemas/lineage.json first. Only output store names address files. Original paths and evidence are descriptive. Use a single writer and hydrated source bytes. Each source is written exclusively before the step. Repeat identical imports to resume after interruption. Investigate conflicts and use fresh IDs for corrections. This utility has no HTTP entry point and does not append registry events or charge the ledger. Registry links require independent verification against host events.

## Exporter contract (design stage)

Supply ctx.config.engine (web, godot or unity) and ctx.paths.exportRoots keyed by profile (web-three, godot4 or unity). Resolve each project destination to an absolute local directory in the host. The override is a profile ID only. Also supply ctx.paths.projectRoot as the absolute repository root. Authenticated GET settings accepts no parameters and returns only ok, engine (display name) and exportPath (slash-separated relative to projectRoot). Unknown engines and missing destinations return null for the corresponding fields. Paths outside the project are hidden. These lexical checks are for display only. Publishing is disabled. Recheck real paths, links, target identity and owner approval before any future write.

The patch reads engine and optional artStudio.characters.exportRoots from the harness config on each request. Supply the destinations as repository-relative folders with forward slashes, for example:

```json
{"artStudio":{"characters":{"exportRoots":{"web-three":"public/characters","godot4":"Game/characters","unity":"Game/Assets/Characters"}}}}
```

Each segment starts with an ASCII letter, digit, underscore or hyphen and may also contain spaces or dots thereafter. Set only the profiles you use. With an explicit map there is no fallback for invalid or absent entries. Without the map, a web prototypes-workspace uses prototypes/<active>/public/characters for an active registry entry. That is a display default only. Other layouts require explicit destinations.

See server/exporters/index.mjs for the interface. Pass validated GLB bytes and neutral records to preview and build. Use glTF axes, metres, Y up, bone-local xyzw rotations and standard morph names. Keep profile selection and paths outside the manifest. Preview should report weight limits, texture formats, morph counts and bone name collisions.

### Godot 4 post-import

Harness developers can check the importer in a disposable project.

1. Copy `engines/godot/addons/playdreams_characters/` to `res://addons/playdreams_characters/`. This is an [EditorScenePostImport script](https://docs.godotengine.org/en/stable/classes/class_editorscenepostimport.html) selected per scene.
2. Stage the complete godot4 snapshot under the configured project folder, for example `res://Art/Heroes/manifest.json` and `res://Art/Heroes/fox/fox.<sha256>.glb`. Keep paths relative to the manifest. Use the reviewed snapshot as the source of approval.
3. Select the GLB in FileSystem. In the Import dock set Import Script to `res://addons/playdreams_characters/character_import.gd` and click Reimport. Keep the .import settings. Assign the script for each new digest filename. After a manifest change that affects the imported scene, or a rollback, publishing marks the sidecar (`playdreams_manifest` under `_subresources`), so Godot reimports the model on its next scan or `--import`. A publish that changed only Game look values does not: the game reads them from the manifest while it runs. If you staged the manifest by hand, reimport the model yourself.
4. For a clean import run `godot --headless --path <project> --import`. Inspect the scene root metadata. Compare playdreams_character, playdreams_revision, playdreams_outfit, playdreams_sha256 and playdreams_clips with the active entry. Compare the imported skeleton, animation playback and blend shapes with the GLB. The script leaves the native scene hierarchy and tracks intact.
5. In a disposable copy change the manifest SHA for the matching path and reimport. Expect a digest error. A retained GLB outside the current binding gives a warning and imports without studio metadata. Metadata describes the last import and does not select the active revision at runtime.

Socket attachments, loadout scenes and face animation libraries will follow their manifest features in P3c and P5f.

### Unity character catalog

For harness developers in a disposable Unity project with [glTFast editor import](https://docs.unity3d.com/Packages/com.unity.cloud.gltfast@6.0/manual/ImportEditor.html) enabled for GLB files.

1. Copy the entire `engines/unity/com.playdreams.characters/` directory under the project's Packages directory as an embedded package. Keep the script GUID and commit generated metadata. The editor uses [Newtonsoft Json](https://docs.unity3d.com/Packages/com.unity.nuget.newtonsoft-json@3.2/manual/index.html). The runtime assembly only needs UnityEngine.
2. Stage a reviewed Unity snapshot under Assets, preserving paths relative to manifest.json. Wait for glTFast to import the GLBs as prefabs. Select manifest.json and choose **Assets > PlayDreams > Import Character Manifest**. For batch verification run the following with the project closed.

```text
Unity.exe -batchmode -nographics -projectPath "<project>" -executeMethod PlayDreams.Characters.Editor.CharacterImporter.ImportBatch -characterManifest Assets/Characters/manifest.json -quit -logFile "<log>"
```

3. Check PlayDreamsCharacters.asset next to the manifest. Compare each ID, revision, outfit revision, SHA-256, clip list and prefab reference to the active entry. Inspect bind transforms, clip playback and blend shape names on the imported prefab. A game can reference CharacterCatalog and instantiate the matching entry's prefab.
4. Repeat after a promotion or rollback. The catalog updates in place. Retained GLBs outside the manifest are ignored. In a disposable copy corrupt one active GLB and retry. Expect a digest error before the catalog changes.

The catalog reflects the last successful manual or batch import. Sockets and loadout variants follow in P3c, Avatar creation is available in rig draft preview and face clips in P5f.

### Offline FBX option

For Unity projects without glTFast, install the same embedded package. In trusted host staging code, use the Unity adapter on a reviewed snapshot.

```js
const {adapter} = selectExporter(ctx, undefined, "unity");
const files = await adapter.buildFbx(snapshot, ctx);
```

This returns the usual relative path map with manifest.json and the active GLB plus a sibling .fbx and .fbx.sha256 (lowercase hex and newline). Retain the files for other active entries. The canonical GLB digest identifies the revision. The checksum detects transfer errors and does not authorize a conversion. Review the derived files together before staging under Assets. This option is separate from live publishing, which only writes GLBs and the neutral manifest.

Supply ctx.blenderRun through windowsRunner under the exclusive jobs lock. The export_fbx operation stages a self-contained GLB as model.glb, runs the pinned export_fbx.py after the isolation check and returns result.fbx as a Buffer. The input limit is 32 MiB and the entire stage must fit 64 MiB. Run the optional fixture check from the package with `node tests/fbx-smoke.mjs "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe"`. It checks binary output, checksums, fox clip names, skin, jawOpen and socket_head without launching an engine.

For harness developers, select **Assets > PlayDreams > Import Character Manifest (FBX)** or add `-characterFbx` to the batch command above. Every active entry needs both companions. Check prefab scale, skeleton, animation takes, blend shapes and material textures against the reviewed GLB. FBX conversion may change these, particularly complex materials and multi-object animations. Catalog clip names are from the canonical GLB. Corrupt a disposable FBX and check that reimport fails before updating the catalog.

## Reading sources

GET /api/art-studio/plugin/characters/lineage?id=hope&rev=r0-legacy uses the same session check as library. See [tool arguments](mcp/README.md). For the linked MCP transport supply ctx.mcp.bind(name, handler) and ctx.paths.characters only after authenticating the link. The patch adds the read to the action registry and restricts it to MCP. Supply ctx.registry.records() as a read-only Map of folded art records. The patch folds the event log on demand without updating the registry index.

The P1 backfill is ordered by two-digit step number. A revision query includes shared steps and that workspace revision. Full history includes all revisions. A step filter runs after dependency checks. The reader verifies stored files up to 32 MiB and the current exported revision against local bytes. It never opens original paths from evidence. Unstored references remain unverified. Missing or changed copies mark affected steps and dependent steps stale. Unknown and ambiguous producers remain gaps. This is an integrity check for linear backfills. Branch selection and rerun invalidation will need explicit parent records.

Only recorded registry parents or the specific inferred candidate on the record can supply generation details. Candidate bytes must match the folded file digest. Inferred estimates are evidence only. Never add them to the ledger. Render all returned text literally.

## Sources pane

Use ?id=hope&pane=sources to open the current revision’s chain. The pane also works on reference cards. Actor identity is absent from the historical schema. Task estimates exclude registry image estimates, which appear beside each generation link.

GET source-image?id=...&step=...&sha=... under the same authenticated plugin prefix takes an optional rev and returns a data URI. It reads only the matching stored step output after a fresh digest check. Trusted local PNG and WebP files are limited to 4 MiB each and header dimensions of 2048 and 1536 pixels per axis respectively. Previews use the original bytes at thumbnail display size. The route never fetches a registry URL. No image bytes are added to char_lineage.

## Library facts

Authenticated GET library and GET show?id=fox use the [same filters and arguments](mcp/README.md) as char_list and char_show. HTTP responses may include preview data. Cards use the current validated workspace model and its clips, documented design approvals and the retired tag. Raw source files alone do not advance a workspace stage. Rigged, optimised and in-game stages await bone maps, build checks and manifest evidence. Approval never authorizes publication.

The latest source date and unique Tripo task estimates come from validated step metadata across revisions. Missing estimates remain null. Open Sources for integrity checks. Needs attention currently covers unreadable history and invalid revisions. Job gates and budget checks are pending.

## Preview measurements

The seven built-in light presets follow the review mock-up, with the sun rotated to match the initial camera. Fog uses a fixed 12–60 m range outside studio grey. Project lighting overrides are pending. The reference figure stands at the rest bounds minimum. Turning it on may zoom out.

The provisional limits in client/budget.js compare triangles, unique skin joints and the longest texture edge. Hero is the biped default and Small is the fallback. These are editable preview choices only. The additional Medium head allowance is not classified separately. Metrics without proposed limits remain informational. Draws count primitive instances in a single pass. Max influences counts positive weight slots across all WEIGHTS sets before runtime normalization. Texture memory assumes RGBA8 with full mip chains per declared texture. Vertices times joints is a workload indicator, not a timing measurement.

## Rig inspection

Authenticated GET validate?id=fox&rev=r0-legacy shares the char_validate handler. A refresh rechecks the current workspace revision and digest and rebuilds the inspection cache. Tree entries use glTF node indices with the nearest joint ancestor as parent. Unused joints and non-joint animation targets are advisory. Name matching seeds the 22 humanoid slots. The tripo-biped profile allows Tie and Curl by default. The allowed array holds glTF joint node indices. unusedWarnings excludes these from the unweighted joint list. POST rig-map?id=<id>&rev=r0-legacy takes {previous, map} with the current generation and verified checkout. Use the last mapSha (bare hex or null on first save) for previous. The host replaces maps/<GLB digest hex>.json atomically after checking the prior hash, slot order, node membership and uniqueness. See schemas/rig-map.json. As for sockets, rigHash conservatively covers the entire GLB. Saving updates diagnostics and the next offline rig export. The library stage, GLB and previously built files stay unchanged.

The restricted reader supports one to eight consecutive paired JOINTS and WEIGHTS sets per skinned primitive. Integer weights use normalized unsigned bytes or shorts. Float weights must be finite and within [0,1]. A positive sum differing from 1 by more than 0.00001 counts as unnormalized. Zero sums are counted separately. Over-four counts flag portability concerns. Counts include every skinned primitive instance. This inspection does not certify bind matrices, pose, scale, motion or engine compatibility.

### Optional jumper mask

Under the character directory add masks/<uvHash>/regions.json (schemas/regions.json) and regions.png. All three digests are lowercase SHA-256 hex. Hash the entire GLB for model and the PNG for sha256. For uvHash concatenate packed float32 TEXCOORD_0 and uint16 triangle indices in original little-endian order, then hash once. The first profile supports one primitive and one 2048 square base colour atlas on UV0. Record the number of white pixels including padding as texels. Check overlapping UV footprints during authoring. Only shared = 0 is supported.

Use a binary black/white 8-bit grayscale PNG, no filters, no interlace, one IDAT and no ancillary chunks. Authenticated GET regions takes id, rev and sha. It checks the current revision, layout, digests, PNG structure and coverage before returning a row-major bitset (low bit first, top left origin). The preview multiplies decoded sRGB bytes by the swatch channels divided by 255 and rounds to nearest. Alpha and unselected bytes stay intact. Use the same calculation on the original decoded atlas and lossless output for future baking. Check decoder parity before accepting a bake. Automatic mip generation can still mix nearby islands at distance.

To switch masks offline, keep the original pair intact. Add the reviewed PNG as `<sha256>.png` in the same directory with exclusive creation. Archive its regions record as `<sha256>.json`. Atomically install a copy of that record as `active.json` while the host is stopped. Only the selector and selected PNG are needed at runtime. Invalid selections disable tinting. Restore a prior selector or remove it to return to the original pair. Existing outfit revisions keep their original mask digest.

## Outfit drafts

GET regions also returns generation and draft. A missing draft has an empty previous string. A compatible draft adds tints. A mismatched mask, UV layout or model returns stale with the old revision hash and omits tints. Corrupt records fail closed.

POST draft accepts the [char_draft arguments](mcp/README.md) without workdir, up to 2048 bytes of JSON. Supply the session token, exact Host and Origin, Content-Type application/json, X-PD-Generation from the preview and the tab's X-PD-Edit-Target in Git projects. The patch accepts only the mounted checkout. The linked MCP transport checks generation and link identity before dispatch. Both paths require a live exclusive host and recheck the write capability after reading the model and mask. Hosts without these capabilities remain read-only.

Store each canonical outfit as outfits/<sha256>.json under its character. A flushed temporary file is hard-linked exclusively to the digest name. Identical files can be reused. Compare the previous digest and replace outfits/draft.json by rename in one synchronous turn. Use one host process per checkout on a local filesystem with hard links and atomic rename. External writers are unsupported. A crash can leave a temporary file or an unreferenced revision. Never infer approval from these records.

After patching, run draftSmoke from harness-patch/draft-smoke.mjs with handlePrivateRequest, invoke from the action registry, resolveWriteTarget from art-write-root and repoRoot. It uses a disposable Git checkout with copies of the development Hope revision and masks. For browser coverage also pass a Playwright browser and cacheDir from viewer-runtime.mjs. The test copies the installed viewer runtime into the temporary checkout, compares rendered pixels across reloads for each swatch and checks stale tabs and changed masks. Optionally pass a captures directory for reload.png.

The browser test observes the 2048-square atlas at the first canvas write. For each swatch it compares every channel with the decoded source and the local mask. This development atlas has no masked pixels that stay unchanged under the three coloured swatches. Original must restore every byte. The check precedes texture filtering and cannot measure visible mip bleed.

The shell forwards the generation option through the host API fetch dependency. The standard edit target hook handles EDIT_TARGET_REQUIRED and WORKDIR_UNKNOWN with one retry. A different mounted checkout is refused. The user must reload after an unconfirmed save to inspect the current draft. Hosts without generation render a read-only preview.

### Studio-only socket preview

Authenticated GET items returns the single bundled rigid fixture with its provenance and base64 GLB. GET sockets takes id, rev and the bare model sha, as for regions. Supply one immutable file under the character directory at sockets/<sha256>.json. Use the lowercase SHA-256 of its exact UTF-8 bytes as the filename stem and preserve line endings. The response adds socketSetSha from the verified filename. P1 conservatively uses the entire revision GLB digest for rigHash, including hierarchy, rest transforms and inverse binds. Any model byte change requires rechecking the socket. Without a draft pointer the directory must have a single seed set. Missing joints, ambiguous joint names and non-unit transforms are rejected.

POST sockets uses the same query, live generation and checkout guard as POST elements. Send {previous, pos, quat} with the last socketSetSha, a position within one metre of the joint and a unit quaternion. The host preserves the bone, name, kind and scale. It checks the previous digest and installs the immutable child with parent set to that digest before replacing sockets/draft.json. Use one writer process per checkout. The pointer selects a studio draft only.

The viewer inventory patch adds TransformControls.js from three 0.187.0 to the view group. On a previously populated cache, opening Edit hand socket detects the missing file. Refresh the runtime in Gallery then reload. Numeric edits remain available without the gizmo. Run socketSmoke from harness-patch/draft-smoke.mjs with the draftSmoke browser arguments and a seeded Hope directory. Optionally supply controlsFile from that exact three release for the disposable cache. The runtime verifies its hash.

Example shape for a built rig with a right hand joint, replacing the placeholder with the full digest and measuring the offset for your own rig

```json
{"rigHash":"sha256:<digest>","parent":null,"sockets":[{"name":"hand_R","kind":"hand","bone":"R_Hand","pos":[0,0.074,0.03],"quat":[1,0,0,0],"scale":[1,1,1]}]}
```

Use the built parent bone's local frame, glTF axes, metres and quaternion xyzw. The lantern origin is its handle centre. No inverse scaling is applied. The development smoke checks the full grip world matrix against the animated bone times the stored offset at five samples per clip. This does not assess finger closure or mesh intersections. For draft hand exports see below.

### Independent lineage check

With checkProject enabled, pass smoke an optional `evidence` object. Supply `digests` as a Map of project-relative paths to SHA-256 hex computed from an independently selected list of original artifacts and scripts. Supply `ledger` as the development snapshot of Tripo log rows with name, status, task_id, ts, credits_consumed and cost_usd. Keep both in the host test process. Never read arbitrary paths from the API. This check expects the original Hope and stag task sets and filenames. New successful tasks require reviewing the snapshot. Matching current hashes cannot prove historical download identity.

## Offline tint check

The internal bakeTint function reads a saved legacy outfit through ctx.paths.characters. It checks model, UV, active mask and outfit SHA-256 pins before dispatch. The only worker operation for this check is ctx.blenderRun("bake_tint", {jpeg, params}). The host stages atlas.jpg and tint.bin in a fresh directory. Parameters are three RGB bytes followed by the 524288-byte coverage bitmap in row order, low bit first. Pass the directory after -- to blender/bake_tint.py in a factory background process. Return result.bin as a Buffer containing two 2048 square RGBA8 planes, original then painted. The server checks the paint against the preview calculation and rebuilds the GLB with a lossless PNG.

For a trusted local legacy character, call smoke(browser, absoluteBlenderPath, absoluteCharactersRoot, id) from tests/bake-smoke.mjs with a headless Playwright Chrome browser. It creates a disposable Lagoon outfit, bakes twice, compares every other buffer view and checks both textures in Chrome. Use Blender 5.3 and Node 26 for this check. Decoder and compression differences across versions remain untested.

### Windows offline host adapter

Use harness-patch/windows-runner.mjs windowsRunner(absoluteBlenderPath, ctx.paths.jobs) for ctx.blenderRun on Windows x64. Supply the trusted local Blender 5.3 installation from host configuration. Windows PowerShell 5.1 must permit Add-Type. There is no fallback. The optional signal in the input object requests cancellation. Smoke checks busy rejection and cancellation before the two successful bakes.

The launcher compiles TintWorker.cs in a fresh temporary root and grants a random AppContainer SID access to the staging directory. Blender receives a separate path-only environment, no inherited handles and no network capabilities. A job object assigned at process creation limits the worker to one process and 2 GiB of committed memory. Closing the job ends the worker. The launcher waits up to 90 seconds and checks cancellation every 100 ms. A session-local named mutex refuses concurrent launchers. The host accepts one 32 MiB regular result with one link and caps launcher diagnostics at 8 KiB per stream. Do not forward raw launcher errors to clients.

The launcher scans stage before launch, after each 100 ms wait and after exit. The 64 MiB logical size budget covers the 16 MiB maximum JPEG, parameters, scripts, 32 MiB result and temporary files. The scan allows 256 entries and eight nested directory levels. Reparse points, scan errors and excess usage fail the bake and stop any running worker. Polling can miss short bursts and permits overshoot. It excludes alternate streams and storage outside stage, including the AppContainer profile. A hard disk quota still needs host support.

The first Python script checks the live token and job limits, absence of a synthetic environment marker and denial of a synthetic parent file. No real credentials are used in these checks. See [Windows AppContainer isolation](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation). This is a trusted offline check only. Token checks do not test actual socket denial or every file ACL. Keep untrusted inputs and live HTTP/MCP jobs disabled pending independent review. Revalidate pins and generation before registration. A successful bake grants no publish approval.

### Offline job recovery

On Node 26 use openJobs(ctx) from server/jobs.mjs once per trusted local jobs directory. Supply an absolute ctx.paths.jobs, a generation nonce, a synchronous isCurrent(generation) predicate, paths.characters and blenderRun. The directory must be private, on a local filesystem supporting SQLite locking and atomic rename. Keep owner.sqlite in place. An exclusive transaction holds the lock until close() or process exit. JSON files hold the run state.

Call start({id,rev,model,mask,uvHash,outfitRev}) to get a job id and completion promise. Read status(id) or request cancel(id). Wait for completion before close(). Only one bake may run. The runner flushes each record before rename and acknowledges cancellation after saving the request. A storage failure requires reopening. Startup removes abandoned job record temporary files, marks pending cancellations cancelled and interrupted computations failed. Retry explicitly with fresh pins and a new job ID. Invalid records block startup. Recovery covers process exit. Power loss and multi-machine ownership remain untested.

After openJobs takes ownership, await recoverWorkers(ctx.paths.jobs) from harness-patch/windows-runner.mjs before accepting work. Keep the lock through cleanup and completion. The Windows runner repeats recovery before each bake. Reserve jobs/tint-work exclusively for the runner. Each random directory name determines one AppContainer profile. The launcher opens its ready file exclusively before creating that profile. Recovery deletes ready first, preventing late startup and refusing cleanup while the launcher holds the file. If an old launcher is still finishing or cleanup fails, leave the directory intact and retry recovery before dispatch. Recovery never scans global temp folders or profiles from older versions.

On Windows the standalone suite compiles TintWorker.cs with Windows PowerShell and exercises the scanner in temporary directories. It accepts 64 MiB across 256 entries at depth eight, rejects each limit exceeded by one and refuses junctions at the root and below it.

Run `node tests/worker-smoke.mjs "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe"` from the package on Windows x64 in a quiet session. The disposable probe requests a 3 GiB commit under the 2 GiB limit without touching pages. It checks live cleanup refusal, stops only its own PowerShell launcher, checks Blender exit and profile removal, then exercises a missing executable. A disposable copy of the runner launches a probe that terminates its own Blender process. The runner must return BLENDER_EXIT and remove its workspace. Two further workers create an oversized nested file and too many nested entries. Each must stop before its sleep ends and leave a recoverable workspace. A final worker attempts to exit successfully immediately after an oversized write. The launcher must reject the result and clean up the profile. This opt-in test requires no character data.

### Offline draft registration

Use one trusted writer per project and keep the jobs directory paired with the same characters root across restarts. Exclude revs/.drafts/ from version control. No external project edits during registration. After the worker returns, the runner reads the workspace model and mask again, checks the UV and outfit pins, and rechecks host ownership. The registering record persists the intended revision ID and output hash. Both files are flushed under revs/.drafts/.<job> before a single same-directory rename to revs/.drafts/<revision>. The workspace pointer stays on the legacy revision.

The r1- suffix hashes the UTF-8 JSON body of rev.json without id or trailing newline in server/registration.mjs field order. The job and creation time distinguish repeated attempts. See schemas/tint-rev.json. Rig and indexed clip pins conservatively cover the entire output GLB, so even a tint change invalidates them. UV pins retain the packed atlas layout convention.

If registration fails, close and reopen. Startup checks any registering job against the final directory and reconstructs its metadata from the job, script pin and verified GLB. A mismatch blocks startup. Without a final directory the attempt fails and its staging files are removed. Older computation-only done records have no revision. Recovery does not audit already completed jobs. Verify immutable bytes again before consumption. No asset registry append, HTTP/MCP dispatch or publish approval is implied.

## Trusted local job host

The patch leaves execution disabled by default. For a custom host, call await startLocalJobs(host) from plugin.mjs once per exclusive checkout generation before accepting requests. Supply absolute paths.characters and paths.jobs, generation, synchronous isCurrent(generation), recoverWorkers, blenderRun and synchronous trustedTint(input). The latter must check id, rev, model, mask and UV digest against independently reviewed local assets. Avoid untrusted projects. Recovery runs under the SQLite lock. Startup failure prevents dispatch.

Pass the returned localJobs and identical roots and generation to every register(ctx). Supply synchronous jobActor(req) from authenticated metadata (user, jen or astra) and canWrite(req) for checkout and generation, including status reads. MCP supplies these through closures on a verified linked session. Neither credentials nor actor come from payloads. These identities assume one trusted local user and one instance of each agent role. They grant no approval authority.

POST job, job-status and job-cancel take the corresponding MCP JSON bodies, no query, authenticated origin, checkout context and x-pd-generation. Use a 2048 byte decoder limit. Poll status until terminal. On shutdown await localJobs.shutdown() to refuse new calls, drain the active job and release ownership. On storage failure restart with recovery. No automatic retries.

### Disposable Windows integration

In the patched host, await enableCharacterJobs(studio, {blender, reviewed, pageActor, actorForLink}) from project-tabs.mjs after creating the exclusive generation. Use the same studio object for handlePrivateRequest and registry deps.studio. Supply the absolute Blender executable and an array of independently reviewed {id, rev, model, mask, uvHash} records. The saved outfit is checked separately at bake and registration. No project setting enables jobs.

Only set pageActor for a trusted single-role session. All holders of that session share the role. A page request proves no human approval. Resolve actorForLink(linkId) synchronously from host-owned bindings established after authentication. Revoke bindings when links disappear or change identity. Never infer a role from a caller-selected link ID, actor stamp or chat ID. Missing roles deny access. Linked status reads use the mounted checkout and generation. Linked writes additionally require a matching resolved workdir.

Await the returned stop function before dropping the host generation. It detaches both transports immediately and drains the current job under lock. Keep the generation live through the drain if registration should complete. No production host startup or shutdown hooks are enabled.

For the integration check call jobSmoke from harness-patch/job-smoke.mjs with repoRoot, blender, reviewed and the following injected exports from a disposable patched harness.

- handlePrivateRequest from sprite-studio-mount, resolveWriteTarget from art-write-root and enableCharacterJobs from project-tabs
- invoke from action-registry, createLinkClient from link-client, createLinkHub from link-hub and createLiveRoutes from live-stream in playdreams-mcp

Use the development Hope pins. The test creates its own Git checkout, ephemeral listener and registered links. It verifies disabled access, stale generation, unknown actors, missing link authentication, input pin refusal, actor isolation, cancellation on both transports and successful registration across shutdown. It returns the Lagoon GLB hash. No production role resolver or persistent link credentials are used.

### Reviewing a completed bake

Use POST job-review with {"id":"<job id>"} and the same request checks as job-status. The linked counterpart char_job_review is a checkout write. Only the initiating role can review. Supply the job host with absolute paths.projectRoot and synchronous registry.records() and registry.append(event, actor). The actor is the host-resolved requester (ctx.jobActor); the host stamps it and the art-direction fingerprint onto the event. The patch folds the complete event log, refuses malformed or partial logs and uses the harness lock for append. Reserve a-tint- followed by the revision digest for this exclusive writer.

The draft directory rename remains the commit point. First review registers the derived GLB. Until then the completed job is available by id only. A registry failure leaves the committed directory intact. Retry review with the same id. A matching folded record succeeds without another append. Deleted or conflicting entries require investigation. The legacy parent has no explicit art ID, so parents is empty. generator.params records the parent revision, GLB, mask, UV, outfit and script digests, tint, job and output. The response reports that step as lineage. Review checks the saved outfit and output bytes against their pins, without rereading the current mask or rebaking.

POST job-model with the same body retrieves the verified GLB as model/gltf-binary without changing the registry. Both endpoints require the original input pins to remain trusted. Neither changes the workspace revision, grants approval or publishes. Registry visibility follows host gallery permissions. Keep these capabilities on disposable trusted projects only.

### Local worker recovery

The Windows launcher reserves exit status 71 for a nonzero Blender exit. The adapter rejects with code BLENDER_EXIT. Custom hosts can return the same error code. The job service records only the reason blender_exit. Cancellation and project generation changes take precedence. A script error, crash and forced termination may all give a nonzero exit, so the UI reports an unexpected exit without guessing the cause.

Rig stores the pending job ID in sessionStorage by character and parent GLB hash once the start response arrives. Return to Rig in the same tab to resume status checks. Review recovered rig draft verifies the job, parent and GLB before opening. The previous reviewed shortcut remains available. Losing tab storage or reloading before the server returns the ID requires a host lookup.

### Local bake controls

GET regions reports jobsEnabled when the host supplies local jobs and a page role. This only controls visibility. Dispatch checks checkout, role and pins again. The shell passes binary:true requests through the same session, generation and edit target handling as JSON. On success apiFetch returns an ArrayBuffer. The browser checks the GLB digest against the reviewed output before opening it.

The tab remembers one job ID per host generation and character in sessionStorage. After reload, choose Review draft again to reopen it. Only status polling resumes automatically. Starting another bake replaces this shortcut. If the start response is lost, inspect the host job records before starting another job. Clearing tab storage loses the shortcut. A failed review can be retried by ID. Rig shows the parent validation for the texture-only bake.

Pass browser and cacheDir to jobSmoke to include the headless Chrome tests. Optionally set captures to an output directory. The disposable fixture also copies the parent history, stored sources and preview. Tests cancel a bake, reload a running bake, verify the same job ID, reload a completed job, reject a substituted model, compare the saved and baked canvases at equal dimensions, inspect Sources and return to editing. The normal draft tests run after job shutdown.

## Publishing a reviewed draft behind the host's approval card

The package never approves a publish. It exports planPublish(ctx, req, {job, revision, profile?}) and publishTint(ctx, plan, approval, req). planPublish reviews the job through the job owner (checkout, generation, actor and trusted inputs) and returns the plan: {v:1, action:"char_publish", id, job, rev, generation, outfitRev, source, outputSha256, profile, format, destination, prevManifestHash, extrasSha256}. The destination is the configured export root relative to the project root; no request field names a path. extrasSha256 pins the host's v2 payload (ctx.publishExtras(character, lineage): sockets, loadouts, items, springs, face clips, eye atlas) by digest, or is null.

The host freezes the plan, shows it on its destructive approval card and lets the human approve it. Only then does it call publishTint with the frozen plan and the approval id (apr_ followed by 24 hex), which becomes the manifest entry's approval. publishTint re-reads the live snapshot and refuses with code MANIFEST_MOVED (status 409) when the destination manifest is no longer prevManifestHash, and PLAN_CHANGED (409) when any other field differs. It checks again immediately before the manifest switch. Every other refusal is "Character publish unavailable". A godot4 publish whose .import sidecars could not all be marked still succeeds and lists them in reimportInGodot: reimport those models in the editor. config.enablePublish must be true in the host context.

POST publish binds only when the host supplies localJobs and ctx.approvePublish(req, plan). The host answers {status:"approved", approval, plan} for the plan the human approved (the page sends its page key, the human's own click), or its card answer; needs_confirmation returns {ok:false, status:428, code:"NEEDS_CONFIRMATION"}. The package binds no MCP publish: the harness registers char_publish itself (playdreams-mcp/actions-char-publish.mjs) as a destructive action whose resolve freezes the plan, so the card's digest binds it, and a used card never publishes twice.

## In-memory snapshot export

Omit profile to select the configured engine or request web-three, godot4 or unity explicitly. Each needs its own configured destination. For the example above, the Godot project root is Game and its manifest is res://characters/manifest.json. The Unity manifest is Assets/Characters/manifest.json under Game. Resolve each file path relative to the manifest directory. Unity requires glTFast for this path. See the [Unity character catalog](#unity-character-catalog). For projects without glTFast see the [offline FBX option](#offline-fbx-option).

All profiles share the same manifest encoder and GLB validation. Preview reports morph counts, duplicate joint names, texture formats and maximum skin influences. Unity warns above four influences. The uncompressed format accepts embedded PNG and JPEG only. Keep live publishing disabled.

Inside the approved callback, pass the callback payload and previous manifest Buffer (null for first deployment) to tintSnapshot from server/manifest.mjs. Use only a trusted writer holding the destination lock. Previous bytes must match the approval digest and round-trip through encodeManifest exactly, including two-space indentation and trailing LF. Preserve existing entries and their immutable files. Unsupported schema versions and unknown fields fail closed.

Use selectExporter(ctx, undefined, payload.args.profile) from server/exporters/index.mjs. The adapter preview returns inspection messages and build returns a Map containing the changed GLB and manifest.json. Both reject invalid inputs. The GLB path is <id>/<id>.<full digest>.glb. No re-encoding or decoding is required. Stored socket transforms and static named position morphs survive byte for byte. The viewer accepts named position targets and LINEAR or STEP weight channels. It limits the sum of vertex counts across all targets to four million. For browser verification, call faceSmoke from harness-patch/face-smoke.mjs with browser, repoRoot, cacheDir, handlePrivateRequest and an optional existing captures directory. It compares 21 matched body and combined samples on a disposable two-joint rig. The Nod and Talk checks compare the world matrix against a moving parent and head with a known local delta. Talk adds absolute jaw weights. The viewer accepts one unambiguous Head joint (including Rig_Head or mixamorigHead), ignores no extra tracks and hides face playback for incompatible clips. Weight and rotation actions use the same mixer and time. The first rotation key is the reference. This is a preview convention. The exported GLB retains its authored keys. Clip labels follow the review index and are limited to 80 characters. Never treat this in-memory result as authority to write.

### Disposable publish tests

Use one startLocalJobs owner and one private jobs directory per checkout. All writers for a destination must share that owner. Its exclusive SQLite transaction excludes other host processes. An in-process lock rejects overlapping builds for the same canonical root. Use a trusted local filesystem with atomic rename and hard links. Do not share export roots across checkouts or allow external writers.

The writer flushes and verifies temporary files, installs the GLB by exclusive hard link or verifies identical existing bytes, then replaces manifest.json by rename. Success returns published, revision and manifestHash. After interruption or a lost response, inspect the canonical manifest and its approval ID before requesting another decision. Roll back by publishing the previous reviewed job with fresh approval. Keep both immutable GLBs.

If a process dies between GLB link and unlink, a newly approved publish of the same GLB can recover under both locks. The writer verifies the approved bytes and exactly two links. It removes only a regular .publish-<UUIDv4>.tmp sibling with the same device and nonzero file ID, then verifies the remaining single link and bytes. Other link conflicts block reuse. Inspect remaining orphan GLBs and temporary files offline with all writers stopped. Never overwrite a conflicting digest file. Tests kill the writer after GLB link and before manifest rename. Power loss is outside their scope.

### Inspect an interrupted publish

Stop all writers and use a trusted, stationary checkout. From the package directory run `node server/inspect-publish.mjs "<absolute export directory>"` with the configured directory containing manifest.json. This offline command takes no lock and makes no changes. It checks the canonical manifest and streams SHA-256 over digest-named files one character directory deep. It does not validate GLB structure or inspect arbitrary filenames.

- Each verified model shows its relative path and current approval ID. A null approval means the current manifest does not reference it. Keep these files for investigation and rollback. An absent manifest yields manifest=false.
- temporary lists regular staging files. A model's staging field identifies its matching hard link after an interrupted install. Use the normal approval flow for any retry.
- Exit 0 means the inventory completed without missing paths or conflicts. Review temporary and unreferenced files even then. Exit 1 reports missing bindings or conflicts such as digest mismatches, unexpected model links or linked directories. Exit 2 means inspection failed, including an invalid manifest. Resolve the cause before drawing conclusions about unreferenced files.

### Independent GLB validation

From the package directory, run this optional PowerShell check with Node 26. It installs the Khronos validator in a temporary test host. The package has no validator dependency.

```powershell
$dir = Join-Path $env:TEMP ("character-validator-" + [guid]::NewGuid())
New-Item -ItemType Directory $dir | Out-Null
npm.cmd install --prefix $dir --ignore-scripts --no-audit --no-fund gltf-validator@2.0.0-dev.3.10
@'
import { createRequire } from "node:module";
import { validateExports } from "./tests/validate-exports.mjs";
const validator = createRequire(process.argv[2] + "/package.json")("gltf-validator");
console.log(validator.version());
await validateExports(validator.validateBytes);
'@ | node --input-type=module - $dir
```

The movingAtlasFixture test combines both tracks in one Greeting GLB. For a manual importer check, play Turn with Greeting on the same clock. At 0.5 s both eyelids should close while the head offset follows the animated joint. Seek to 1 s and back to 0.5 s, then stop Greeting. The eyes should reopen and Turn should retain its body pose.

The check resolves the GLB from each exported manifest and compares its bytes to the reviewed input. All three profiles must produce zero errors. The jawOpen and socket_head fixture must also produce zero warnings. The CC0 fox declares a skeleton below several joint branches. The standalone tests verify rejection of the original. For export, exportFox corrects only the skeleton index in memory before review. The two expected warnings at /nodes/69 describe the non-root skinned mesh and its local transform. Parent and local transforms do not drive its skin. Any change to that warning baseline fails the check.

### Opt-in web game preview

The optional Vite development plugin in `server/exporters/web-preview.mjs` binds one game module to the uncompressed web profile. Pass the absolute module path, the existing relative GLB URL, character ID and manifest URL. It expects a single literal call of the form `loader.loadAsync("./hope.glb")`. On a preview server with this plugin, add `?characterManifest=1` to request the default tier from the manifest. Omit the flag for the original path. A missing export fails visibly. The plugin does not run in production builds. No game code imports the studio.

For the optional Hope comparison, run the following from the game directory in a checkout with the plugin two levels up under studio-plugins. Pipe this module to `node --input-type=module`. It uses the game's Vite and Playwright installations and a local Chrome. The test serves the web export in memory using synthetic review metadata and the unchanged model, so both loads should render identically. It checks requests before comparing the game's own turnaround PNGs. The flag is implemented by the development server. The browser test only supplies data and records requests.

```js
import {createServer} from "vite";
import {chromium} from "@playwright/test";
import {readFileSync} from "node:fs";
import {compareHope} from "../../studio-plugins/characters/harness-patch/compare-hope.mjs";
import {resolve} from "node:path";
import {webPreview} from "../../studio-plugins/characters/server/exporters/web-preview.mjs";
const preview=webPreview({modulePath:resolve("src/boat.ts"),legacyCall:"./hope.glb",id:"hope",manifestURL:"./characters/manifest.json"});
const server=await createServer({plugins:[preview],configFile:false,envDir:false,cacheDir:"node_modules/.vite-hope46",server:{host:"127.0.0.1",watch:null,hmr:false,port:49126}});
await server.listen();
let browser;
try {
browser=await chromium.launch({channel:"chrome",args:["--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
console.log(await compareHope({browser,origin:server.resolvedUrls.local[0].slice(0,-1),glb:readFileSync("public/hope.glb"),captures:"../../docs/char-studio/captures/p2"}));
} finally {await browser?.close();await server.close()}
```

To preview an approved export manually, use the same server setup without the browser test and serve the exported directory under the configured public URL. Keep live publishing disabled pending owner approval.

## P3a no-edit reference test

From the package directory, run this optional developer check against a trusted local Hope r0-legacy GLB. Supply a separate review directory. Only merged-idle.png and merged-jump.png are retained there. Intermediate models stay in a temporary directory.

```powershell
& 'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe' --background --factory-startup --python-exit-code 1 --python tests/parts-parity.py -- $hopeGlb $reviewDirectory
```

The probe targets one indexed triangle primitive with packed uint16 indices. It transports vertex IDs as exact float32 integers below 2^24 in a temporary _CS_VID attribute. Blender separates three height bands by material. Each resulting face resolves to its source triple, including across UV seams. For open cuts the writer records three primitive index ranges sharing the original vertex streams, skeleton and animation data. It checks the tagged split on re-import against original weights and evaluated positions at the midpoint of every clip. The merge reads the split index ranges and restores face order. Decoded JSON and binary data must equal the original, including inverse binds. CPU renders of idle, walk, run, jump and climb must match every decoded RGBA8 pixel. This test does not cover edited geometry, semantic labels or the production job runner.

## P3a face identity and label storage

Run the optional identity check from this directory with a trusted local Hope revision.

```powershell
node tests/identity-smoke.mjs 'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe' $hopeGlb
```

The test imports three temporary tagged copies with vertex merging disabled. The coincident case copies all vertex attributes, including skin weights, to a second triangle with separate IDs. The duplicate case repeats the first index triple. Only the original and coincident copies should resolve. Incomplete and many-to-one imports must fail too.

Use server/topology.mjs on inspected GLB bytes. Primitive IDs count skinned primitives from zero in node array order, then mesh primitive order. Each topo-1 block starts with the primitive ID, vertex count and index count, followed by ordered indices (implicit sequential indices for unindexed draws). These are little-endian uint32. Local bind XYZ values follow as little-endian int32 in units of 0.1 mm, rounding ties toward positive infinity. Hash all blocks together with SHA-256. Pin the exact source bytes separately.

tagForBlender assigns disjoint ranges of integer IDs in a temporary float32 _CS_VID stream. Pass the matching ranges to blender/face_identity.py with the imported skinned meshes. resolve returns maps keyed by (primitive, triangle) and (primitive, vertex). Only referenced vertices can be selected. Abort on any mapping error. Never ship the tagged copy.

The internal server/elements.mjs functions take a validated character directory and a topology from the current revision. One studio process owns writes. Supply previous=null for the first save and the last labelsSha thereafter. Undo and redo pass restore with an existing digest. A changed source or topology fails closed. No HTTP editing routes or worker dispatch are enabled by these helpers.

## P3a automatic parts

From the package directory on Windows, run the optional check on a trusted local legacy revision.

```powershell
node tests/segment-smoke.mjs 'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe' $hopeGlb
```

The check uses temporary storage. Call suggestAtlas(ctx, bytes, signal) in the local worker queue. The input must match the original single-draw tint profile with unit UVs. The existing isolated tint worker returns source pixels with an empty mask. Do not enable this for untrusted imports. The function returns a proposal for saveElements and transient geometry, clusters, adjacency, face confidence and per-element summaries. No route or active tint changes automatically.

The seg-1 palette targets a clothed biped with warm hair and skin, a cream top, olive trousers, rust socks and brown boots. Eight or fewer Lab clusters regularize three samples per face. Summed skin weights constrain plausible labels. Adjacent faces vote more strongly at similar colours. Exact reversed edges across UV seams stay connected with a small tie-break penalty. Confidence reflects the score margin. Only the user can accept the map.

For agreement(suggestion, accepted), supply the record elements and binary labels from currentElements on the same pinned source and topology. Compare by element ID. Per-element accuracy uses the accepted face count as denominator. Boundary counts include faces on either side of a cut. Mean distance counts adjacency rings from predicted boundary faces to the closest accepted boundary. Disconnected predictions are reported separately. No reachable samples gives null.

Call tintMask(mesh, labels, label) again after edits. Keep the result pinned to the returned uvHash and current labelsSha. The little-endian bits match the tint worker. Four padding rings spread into unused space. Conflicting covered texels are excluded and counted in overlaps. Review conflicts before activating a mask.

### Parts editor

Open Hope → Parts. Use Labels and Texture to check each part, especially the cuffs, hands and sweater. Correct assignments and choose Save labels. Open Review saved labels and choose Highlight changes to select all faces that differ from the original suggestion. Clear the selection to see their assigned colours. Save any further edits before reviewing again.

Only when satisfied, choose Accept and download report. Return part-label-review.txt for scoring. This local download identifies the model, topology, original suggestion and accepted map by digest. It leaves the workspace and game unchanged. Agreement of at least 90% on the user-accepted Hope map meets the face-count target. Verify against the immutable files using initialElements and elementVersion with the accepted digest. A saved draft or a scripted review alone cannot establish acceptance.

On first POST the response includes initialSha. GET includes baseline with labelsSha and labels when the original suggestion exists for the saved map. Older drafts without a baseline cannot be scored. Never substitute newly generated predictions.

GET elements takes id, rev and sha like regions. It returns the topology digest, face count, current label bytes as a JSON array or null, previous digest and host generation. POST elements uses the same query, checkout and generation headers as draft writes. Supply topoHash, previous, labels, edits and suggestedBy. The host checks the revision and topology, bounds the request to 512 KiB and advances the draft by compare-and-swap. A stale edit fails without replacing the pointer.

The pointer and revision records live under the character's elements directory. The browser uses the original decoded atlas, one indexed skinned draw and one four-influence set. The shared seg-1 code lives in client/segment.js. Browser JPEG decoding can differ from the offline Blender probe. Use the actual suggested labels for agreement testing. Brush distance is measured along adjacent bind-space triangle centres in metres. The selection pass uses the same skinned mesh and a linear depth-tested RGB face ID buffer. The optional through mode tests projected centres.

For the development smoke test inject the patched handlePrivateRequest, resolveWriteTarget and cacheDir exports described under draftSmoke into partsSmoke in harness-patch/parts-smoke.mjs. Pass repoRoot, a headless Playwright Chrome browser and an optional existing captures folder. The test writes only to its disposable project and the requested capture folder.

## P3a open split worker

Run the offline check on a trusted Hope GLB from the package directory.

```powershell
node tests/split-smoke.mjs 'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe' $hopeGlb
```

The smoke test saves a temporary suggestion as a test input. It does not indicate user acceptance. It checks all three adapters in memory with a synthetic manifest and removes the temporary working directory.

Call splitParts(ctx, characterDir, sourceBytes, {labelsSha, signal}) under the worker lock. This internal operation takes a pinned saved map for the packed single-atlas layout. It requires normalized weights with at most four influences and one skin. The host supplies split_parts with a tagged GLB and JSON parameters in buffers. The isolated worker assigns slots, separates by material and resolves every face again. Ordered index ranges carry extras.element on each primitive. Open cuts reuse the original attribute streams, so they are unsuitable for independent edits to shared vertices. The tagged probe is reimported for exact face checks and world-space vertex comparisons at the midpoint of each action. The returned GLB omits temporary IDs. The server reverses the index permutation and checks all other metadata and binary streams against the source.

The result includes padded masks and boundary counts by label pair. Multiple components may represent separate cuffs. Inspect branches, endpoints and non-manifold edges before editing. Explicit overlap and cap operations are unavailable. The worker neither registers revisions nor switches the active tint mask.

### Durable open split drafts

For a trusted offline revision use openJobs(ctx).startSplit({id,rev,model,labelsSha}) on the existing queue. Supply the bare model SHA-256 and the prefixed saved label digest. Await completion and check record.state before reading record.revision. The same exclusive slot, cancellation and generation checks apply to tint and split jobs. This internal entry point has no browser or MCP dispatch. Keep the active outfit and game export unchanged.

The directory revs/.drafts/<revision> commits model.glb, rev.json and masks.bin in a single rename. See schemas/split-rev.json. The source UV digest covers the original index order. Each parts entry corresponds to one primitive and one consecutive 524288-byte mask in the same order, with the top-left texel in bit zero. The revision digest covers both file hashes. Recovery verifies committed bytes without consulting the current label pointer. The extended split smoke test compares the packed bytes with independent worker results and exercises recovery and corruption detection.

The first browser POST elements also supplies initial, the unedited seg-1 label array. Read initialElements(characterDir, topology) to retrieve initial.json and initial.labels.bin. They remain separate from the edited draft even when both arrays start identical. Older drafts have no baseline. Do not reconstruct it with a different decoder or count saving as acceptance.

## P3b selections

POST selections uses the elements query and authenticated checkout headers. The host must enforce the 768 KiB encoded body limit in readJson before parsing. Supply topoHash, labelsSha, faces (an array of unique triangle indices), mode, visibleOnly, view and png (base64 without a data URL prefix). Save the label draft first. Only one skinned primitive is supported. The server derives the element, vertex IDs and anchors, checks the source and stored labels and publishes the JSON last. A successful response contains id, element and count.

See schemas/selection.json. Under selections/ each immutable JSON record references a sibling PNG by relative path and SHA-256. The screenshot worker accepts noninterlaced RGBA8 PNG up to 1600 pixels per axis, bounds inflation, strips metadata and encodes fresh pixels. At most two workers run concurrently per module with a three-second deadline. The viewer scales captures to 560 pixels on the long edge. Camera position and orbit target are in viewer world coordinates, vertical field of view in degrees and clip time in seconds. Rest uses an empty clip and zero time.

Decode tris and ids as ascending little-endian uint32 arrays. Anchors are little-endian float32 XYZ centroids in local rest space in sorted triangle order. Check stale(record, rev, topology) before using IDs. Never recover an exact selection from anchors. These records are inputs to request cards. No repair or approval runs on save.

## P3b request history

POST requests takes the same authenticated checkout, generation and query as selections. The 16 KiB body uses op=list, show (selection), file (selection, type, provider, note), status (request), or note (request, note). Each requests/rq-<uuid>.jsonl starts with a filed event followed by notes and local attempt references. Use one studio writer. The server derives open or stale from the current revision, model, topology and saved label digest. The saved screenshot remains available for stale cards. Replay and writes require a current selection.

An authenticated page with checkout rights represents the user unless jobActor is supplied. Linked tools require a host providing generation, jobActor and live canWrite checks. The patch supplies linked identities only when the job host is enabled. Apply the encoded 768 KiB limit before parsing linked selection arguments in the transport too. The handler checks serialized size after dispatch. A file event is a proposal only. No attempt, verdict, charge or publish is authorized.

### Cuff and top diagnosis

The requests POST operation diagnose takes a request ID in request and uses the existing checkout, generation and revision checks. It requires the single skinned atlas, saved top and hands labels and a validated active jumper mask. The card displays the mask digest prefix. Each run reads the current mask. Reports are transient and never modify history or authorize repairs.

The server counts shared vertex indices and positive finger influences across decoded weight sets using bone name conventions for the biped. It rasterizes texel centres without padding. Exclusive top misses, exclusive other hits and overlaps are disjoint pixel counts. Per-face gaps include any missed samples, even in overlaps. The browser checks the mean of three original atlas samples per face within 10 CIELAB units of either sweater swatch. This can miss small patches or confuse shaded fabric with skin. Check the Texture overlay and review labels before deciding how to repair a boundary.

### Open split review

The browser mirrors the stable triangle ordering of split_parts for a single packed 16-bit index stream. It loads both GLBs independently and samples absolute clip times with matching cameras. RGB counts include any draw-order differences. The rowing fixture applies character-space upper arm and forearm bends after sampling idle, with sweep values -1, 0 and 1. It omits the boat and oar. This is a comparison aid only. A split with all parts visible cannot establish safe cuff overlap when parts move independently.

For a trusted development Hope revision run `node tests/split-smoke.mjs "<Blender executable>" "<model.glb>" --poses` from the package. The disposable test compares browser and worker binary chunks, verifies exact reconstruction and uses headless CPU renders for idle, walk, run, jump and climb. Omit --poses to skip rendering. The test uses automatic suggestions, pending an accepted map.

### Top tint attempts

For Blender extend-region cards, diagnose returns outfitRev and jumper when local jobs and a saved colour are available. POST requests with op=rebake, request, mask and outfitRev from that report. Only the host's trusted model, UV layout and legacy mask are eligible. The server resolves the original saved selection, creates or reuses a detached map and rebuilds the entire top mask with four padding rings. Shared top/other texel centres block the job. Check UV filtering and small triangles visually.

The repair object on job params and revision inputs pins request, base and corrected label digests and bits (SHA-256 of the effective packed mask). The outer mask remains the original outfit mask digest. Registration rechecks the active base labels. The attempt event links to the durable job. Status resolves state and draftRev for the job actor. Failure between job start and history append can leave an unlinked job. Repair drafts cannot publish. Compare draft verifies the job, revision, character, request, base labels and both GLB digests via job-review and job-model. It renders the original and baked GLBs with the saved pose and camera at the current viewport aspect. No overlay or runtime tint is applied. Owner verdicts remain pending.

Pass enableCharacterJobs and blender to partsSmoke for a disposable mixed-selection test with headless Blender. The test checks the GLB against the original decoded pixels and corrected label coverage. The mixed region intentionally includes other garments and is unsuitable for approval.

For Hope, the comparison dialog adds four wrist pairs, fist and reach for each hand. Fist curls the four fingers on each hand from rest, leaving the thumbs alone. Reach aims the upper and lower arms forward. These synthetic stress views test visible seams at the sampled angles only.

## Sketchfab discovery

Open Sketchfab in the library or item preview. The authenticated GET sketchfab route forwards only a public query to the [search endpoint](https://api.sketchfab.com/v3/search?type=models&downloadable=true&q=lantern). The browser loads thumbnails from media.sketchfab.com and opens a sandboxed sketchfab.com viewer only on request. No model archive, local path or credential is required. Search licences are descriptive only.

Verified 2026-12-15 against [OAuth login](https://sketchfab.com/developers/oauth), [download requests](https://sketchfab.com/developers/download-api/downloading-models) and [integration guidelines](https://sketchfab.com/developers/download-api/guidelines). Downloads require the user's OAuth bearer token. Never assume a Blender API key grants this permission. Live imports remain disabled. A future host integration needs a registered OAuth application, a server-side code exchange, an isolated fetch worker and end-user attribution. Recheck the approved model, creator, exact licence and use before fetching. Keep archive validation isolated from credentials.

### Sketchfab decision rehearsal

The bundled host leaves imports disabled. For offline tests create one createImports instance per project generation from server/sketchfab-import.mjs. Supply generation, isCurrent, approvals and a fake provider. Pass only its draft function in ctx.sketchfabImports. Render the confirmation prompt as untrusted plain text. Maintain unique request IDs and independently bind a one-use owner grant to requestId, planDigest and generation. Only the private owner callback calls complete(requestId). A restart or failed attempt requires a new decision.

The fixture adapter provides metadata(uid) with the exact creator and canonical licence fields exercised in tests/sketchfab.test.mjs. Only CC0 1.0 and CC BY 4.0 pass. Both require explicit approval. fetchBytes(uid, maxBytes) returns a bounded Buffer. The host must enforce that limit while receiving bytes. No URL resolver or credentialed fetcher ships here.

In-memory quarantine accepts a self-contained GLB up to 32 MiB or one stored model.glb in the restricted ZIP layout exercised by the tests. Compressed and multi-resource packages are refused. Completion returns inspected GLB bytes, an external-import record and a Markdown credits entry. Registration, derivative change notices, CREDITS.md and manifest propagation remain pending. No project writes occur during this rehearsal.

## Hand loadout drafts

Provide paths.items alongside paths.characters. The local patch supplies art/items. GET and POST loadouts take the same id, rev and sha query as sockets. A write needs the same live checkout and generation guard plus a JSON body with name, socketSetSha and mode (free, carry or rowing). Names use 1-32 ASCII letters, digits, spaces, underscores or hyphens starting with a letter or digit.

Carry registers the bundled CC0 lantern under paths.items/lantern using immutable model.glb and item.json. The metadata digest pins the GLB digest, source, licence and grip pivot. Existing different files block registration. The package uses these local records only. Shared registry events and third-party registration remain pending. Rowing reserves both hands and stores no attachment. No mode changes the game.

The loadoutRev is the SHA-256 of the exact JSON bytes stored under the character's loadouts directory. Reads return compatible revisions for the current socket and model, rechecking the registered lantern if referenced. Socket changes retain prior files. Separate approval and exporter support are required before these drafts can ship.

### Offline hand loadout builds

Call `adapter.buildHands(paths, {id, rev, sha256, socketSetSha, loadoutRevs, itemBudget})` on any of the three profiles. Supply the current character and item roots, the full model hex digest, and the selected socket and loadout hashes with their sha256 prefixes. Choose distinct loadout names. For carry, pass integer caps for triangles, draws (mesh primitives before shadow passes) and bytes. The bundled lantern needs 660, 3 and 32612 respectively. The host chooses the limits. These checks cover the item alone.

The returned Map includes a draft manifest (schemas/hand-manifest.json), character GLB with an empty socket node, and digest-addressed loadout files. Carry adds the registered lantern GLB and credits.txt. Attach at the named node using the loadout grip once. Rowing has no carried mesh. This is an in-memory rehearsal on the workspace revision. Keep it outside game roots. The tint approval and publisher do not cover this format. Production needs a separate approval binding the profile, all input pins and output hashes.

### Trying hand drafts in the development preview

Serve the buildHands map at the configured manifest directory on localhost or HTTPS. Use the Vite preview flag above. After the host loads its character, the transformed module exports previewCharacter, the latest GLTF result. Drafts preload the selected JSON rows and the shared lantern once. The loader verifies row digests with Web Crypto and expects trusted GLBs from the local export host. Regular tint exports keep the original result.

Call previewCharacter.setLoadout("Night") with the exact saved name, or use equip("hand_R","lantern") and unequip("hand_R") on that result. Equip requires a bundled carry row. Select a rowing row before applying procedural arm motion. It clears the prop and blocks equip until a free or carry row is selected. The host owns rowing transitions and the oar. There is no finger animation layer yet.

## Rig weight inspection

The viewer sums all slots naming the selected joint within each skinned primitive, using each skin's joint palette. Counts include vertices duplicated along seams. Colours describe loaded weights. For source normalization and excess influences use the raw validation report, since the viewer can normalize the first set and animation uses the first four slots. Frame influence fits the current pose once. The skeleton overlay connects joint origins. A terminal bone's original authoring length cannot be recovered from a joint transform alone.

### Offline rig edits

Under the existing exclusive jobs lock, call `jobs.startRig({id,rev,model,edit:{op:"rename",from:"Curl",to:"PonytailTip"}})` and await its completion. Supply r0-legacy and the bare SHA-256 of the packed model. The job-rig browser route uses the same edit schema. No MCP endpoint is exposed. Use a unique ASCII identifier for the new name. External name-based socket, map and gameplay references need review before any promotion.

For a single unweighted bone, pass `edit:{op:"add",parent:"Head",name:"HairAnchor",points:[[0,1.4,0.1],[0,1.3,0.1]]}`. The two points are the head and tail in mesh bind space, in metres, over 1 mm apart. The revision records both points. The GLB stores the joint transform and inverse bind.

For reparenting, pass `edit:{op:"reparent",from:"Curl",parent:"Head"}` to startRig. The trusted job-rig route also accepts this edit. Rig > Edit bones > Reparent bone lists alternate parents in the same connected joint tree. It excludes the existing parent, the joint itself and its descendants. Choose a destination explicitly before creating a draft. Blender checks motion compatibility during the job. Both names must be unique joints in the same tree. The host rejects cycles, root moves and unchanged parents. It converts local rest translation and rotation plus packed float STEP or LINEAR translation and rotation keys into the new parent frame. Each changed sampler gets a fresh accessor. Inverse binds, weights and the original buffer bytes stay intact. A static identity wrapper can be lifted off the skinned mesh.

Use near-rigid parent paths with matching motion. Scales must be within 0.00002 of one on the differing paths. The worker checks the parent after reimport and samples nine poses per clip. Unchanged bones must agree within 0.000001. The moved subtree and mesh must agree within 0.00005. A change requiring motion retargeting can fail these checks. The samples do not guarantee agreement between frames.

For removal, pass `edit:{op:"remove",from:"HairAnchor"}` on a legacy input containing that leaf. Only non-root leaves without children, animation targets or joint slot references (even zero-weight slots) qualify. Use one primitive with packed joints and inverse binds and no glTF extensions. The host checks the remapped nodes, animation targets, joint slots and inverse binds against its own reconstruction. The final unused matrix stays outside the shortened accessor. These operations produce separate drafts from the legacy input. The smoke test seeds a second disposable input with the added bone for removal.

The pinned edit_rig worker takes a GLB and UTF-8 JSON edit buffer. It requires a single armature and skinned mesh, unique named actions and at most one million vertices times clips. It samples nine evenly spaced times per action on import and reimport. The maximum absolute difference for every world bone matrix component, world vertex coordinate and bounding extremum must be at most 1e-6. For rename, the host independently requires identical binary data and identical glTF JSON except for the requested joint name. The job records the script hash, edit, parent, clip names and input/output digests in a private draft under revs/.drafts. No workspace switch or publication occurs.

Run `node tests/rig-smoke.mjs "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" <path-to-trusted-Hope.glb>` from the package for the seven-clip check. The test uses a disposable character directory.

For an offline chain draft use the same call with the following edit object. Supply the SHA-256 of the saved selection JSON bytes and the parent joint's exact name.

```js
const edit = {op:"chain", parent:"Head", prefix:"Strand", count:4,
  selection:selectionId, digest:selectionDigest, base:[0,1.4057,0.1044]};
```

Use a single skinned primitive with packed float inverse binds and an unscaled parent. The base hint is in mesh bind space (Y up, metres). The farthest selected vertex sets the slice direction. The fit averages cross sections from the first to last projection. Empty slices fail. Use a continuous, gently curved strand or pass edit.points as count + 1 explicit XYZ triples from base through tip. Moving a shared point adjusts both adjacent bones. The tip defines the last axis. glTF stores joint origins and rotations, without a terminal length.

The worker creates connected edit bones below the chosen parent. By default the weights stay intact. Add reweight: true to the chain edit to blend the chain into selected interior vertices. Any exact position also used by an unselected face keeps its original weights, including duplicate vertices at UV seams. Transfer requires at least one interior vertex. Review the selection before transfer. This requires one mesh with one primitive, a single packed VEC4 joint stream (unsigned byte or short with room for the new indices) and packed float VEC4 weights.

The nearest segment projection gives a position along the chain. A smoothstep between adjacent bone centres assigns at most two new influences. Their combined share rises linearly from zero to one over 32% of the total chain length, measured by shortest selected edge paths from the cut with exact positions welded. Components without a cut receive full transfer. Keep the four strongest contributions from the original and new weights, then normalize. The Blender worker uses temporary vertex IDs to address vertex groups, then packs the weights without the temporary attribute. The host checks the entire binary prefix against the expected transfer, appended joint hierarchy, inverse-bind origins and directions, unchanged original binds and normalized weight sums. Pose checks still apply to all vertices. A selection that moves differently from the parent in existing clips may fail this check.

The Hope smoke uses a synthetic selection of triangles whose three vertices each have over half their weight on Tie and Curl combined. It checks all unselected slots and exercises both chain modes. Spring motion and visual mask approval remain separate.

### Browser chain drafts

Pass allowRigDrafts set to true to enableCharacterJobs on the patched host. This opts the reviewed model and mask tuples into local add, rename, unused leaf removal and chain creation. The default is off. A custom host supplies trustedRig on the job owner and allowRigDrafts on the request context. Preview requires a masked r0-legacy model. Only chain creation requires an open Parts selection. The TransformControls runtime used for socket edits enables axes. Numeric controls also work without it.

POST job-rig takes id, rev, model, mask, uvHash and the chain edit from schemas/job.json. The browser gets the selection file digest from the requests show response. Generation, write target, actor and reviewed pins are checked before the worker starts. The browser sends explicit points in mesh bind space. The stored edit pins the selection and GLB independently of tint data. The worker checks clips and the host verifies the output. Poll job-status, then use job-review and job-model as the same actor. Rig review returns verified lineage, stats and a rig report directly from the draft without a tint registry append. job-preview checks the draft GLB. No rig publish action is enabled. Navigation away or reload can lose the browser link to a running or completed job.

Run chainSmoke in harness-patch/chain-smoke.mjs with the same host and browser inputs as partsSmoke, enableCharacterJobs from project-tabs, a Blender executable path in blender and the reviewed TransformControls.js path in controlsFile unless already cached. The test uses a disposable model, synthetic labels and a connected selection from the lowest Curl vertex to the tie plane, clipped behind the head at Z > 0.05 m. The test sets the root to the rounded Tie origin. Its screenshots compare individual joint influences at the same camera angle. They do not establish clearance during motion.

For each clip and mode, the probe reports the first peak stretch with zero-based face and edge vertex IDs, sample number, clip time in seconds, and bindMM and posedMM lengths. To reproduce a loop peak, start at zero and advance the given number of 120 Hz steps. Seeking directly rebuilds a different motion history. tipMaxMM is the largest tip displacement from the animated chain without springs across all samples in that row.

### Spring preview on weighted chain drafts

Rig offers Spring preview on an explicit joint path with transferred weights. The checkbox starts off on a new draft. Select a clip and pause at a pose to compare the mixer with the simulated chain. Tip offset measures distance from the unsimulated endpoint at the simulation sample. Only the new joints receive rotations. Turning the option off restores their baked transforms.

Save spring revision sends the job ID and settings to POST job-spring through the authenticated job owner. Review verifies the actor, weighted rig, chain order, lengths, collider references and model digest. Under revs/.drafts/ each immutable r2-<digest>.json follows schemas/spring-rev.json and references its r1 parent. Hash the compact JSON body without id in stored order. The <parent>.spring file selects the latest child. Saving again creates a sibling. Reopen rig draft uses the last job ID stored by this browser for the character and source digest. Review requires the original job store. With a saved revision, preview starts enabled. The checkbox only changes playback.

Save settings JSON writes a local file matching schemas/spring.json. The joints array runs from root to tip. Each entry has one segment length in metres at the same index in lengths. Stiffness is acceleration per metre of displacement (1/s^2), damping is exponential velocity decay (1/s), gravity is downward acceleration (m/s^2). The preview uses 120 steps per clip second with a pre-contact local bend limit of 0.14 radians per joint. Scrubbing or changing settings reconstructs up to two seconds of history from the current loop. At loop wrap the solver translates both endpoint samples by the displacement of the chain root, preserving velocity. Local joint rotation after contact correction changes by at most 16 radians per clip second during playback. This softens sudden changes in the animated collision spheres and can temporarily allow penetration of a sphere. Check clearance against the mesh. A scrub can therefore differ from a later loop.

The settings do not change the job, published manifest or GLB. See the web player below. Check loose geometry and pinned boundaries visually before treating a selection as complete.

On chains descended from Head with L_Upperarm, R_Upperarm, Spine02 and NeckTwist01 present, shoulder span sets five approximate sphere sizes and a strand radius. Other rigs retain free motion. Each colliders entry names a bone and gives an XYZ offset from its origin in local metres and a radius in metres. Add strandRadius (metres, default zero) to each radius. At clip initialization and each step, project each finite segment out of the expanded spheres, keeping its length fixed. Contact can exceed the bend limit. Three projection passes are approximate. A fixed root inside a sphere cannot be separated by rotation alone.

### Disposable Hope contact diagnostic

Pass an optional probe object with T (the host's Three module namespace) and GLTFLoader (the matching constructor) to chainSmoke. The test loads the disposable weighted draft in memory without textures and uses the downloaded settings. It samples 40 scrub positions per clip with springs off and on and two continuous loops with springs on. It tests triangle crossings against the connected head and sweater surfaces and tracks stretch of upper edges longer than 1 mm. It requires coincident bind positions in the strand to stay within one micrometre. Side captures use the same paused run pose at 55 percent.

The report counts sampled poses with sweater intersections in frames. At 55 percent, at55 counts distinct selected triangles crossing the sweater and tip55 counts the subset entirely below 1.23 m in bind space. maxGap is the greatest strand seam separation in metres. The sweater is the connected surface nearest the middle of Hope's back. The segment tests can miss coplanar contact, full containment and crossings between samples. The smoke requires zero spring crossings in these scrub poses and every 120 Hz sample across two continuous loops per clip. The stretch column gives the maximum posed to bind edge length ratio for selected edges longer than 1 mm with either endpoint above 1.35 m at bind. Large values indicate possible distortion even when seams stay closed. headFrames counts crossings against the connected head surface. Other clothing surfaces still need separate checks. The loop probe records peak local rotation changes in degrees on wrap and between wraps. Compare original-wrap-74 through original-wrap-78 (parent with the disposable outfit tint), mixer-wrap-74 through mixer-wrap-78 (weighted draft) and wrap-74 through wrap-78 (spring preview). The test checks the playback position at each frame across the 76-step run loop at 120 Hz. The parent tint changes the sweater colour only.

### Offline rig export

After checking job ownership, use `await adapter.buildRig(ctx.paths, job)` for paint, smooth and normalize. These drafts carry an explicit JSON null in spring. Web loadCharacter returns the model for ordinary clip playback. Skip createRigPlayer. In Godot, instance the checked GLB without a simulator. In Unity, Preview Rig Draft creates a scene copy without CharacterSpring.

For a reweighted chain, pass the completed edit_rig job record and the spring ID from review to `await adapter.buildRig(ctx.paths, job, springId)`. All three profiles return a map of relative paths to bytes. Use the GLB path from characters[id].files.default in manifest.json. The file is byte-identical to the reviewed weighted draft. New weighted edits move a skinned mesh from an unanimated identity scene root with siblings to a separate scene root before the pose check. Older drafts retain their original hierarchy and may trigger a glTF warning.

The draft follows schemas/rig-manifest.json. Build while the parent is still the workspace revision. Each build reads the latest saved map for the exact parent GLB. For a saved biped map, characters[id].sourceMapSha256 identifies the source map bytes and humanoid lists all 22 slots in order. Use node as the exported glTF node index and name as the exact joint name. Both are null for a cleared slot. The exporter rejects missing or ambiguous mapped names. Unsaved suggestions, helper preferences and quadruped maps stay in the studio. The Unity draft preview resolves assignments by exact name on the imported hierarchy.

The entry's rev identifies the weighted rig. For chains the spring field holds the full saved revision including parent, GLB digest and settings. A changed latest child requires another review. This draft has no approval and cannot be installed by the tint publisher. Keep it separate from hand drafts and published manifests.

For the optional validator check, append the absolute validator test directory containing node_modules to the rig-smoke.mjs command above. The test uses synthetic collider radii for the metadata round trip and requires zero errors and warnings on all twelve outputs across three profiles and four edits. Use the separate contact diagnostic for fitted collider motion.

### Godot spring mapping

For harness developers using Godot 4.4 or later, use a disposable scene and the trusted buildRig output. The post-import script above expects a published outfit. Leave it unassigned for this draft. Verify the GLB SHA-256 against files.default.sha256 and spring.glb (prefixed with sha256:), and check spring.parent equals rev. Instance the GLB and use spring.settings as follows.

1. Add a [SpringBoneSimulator3D](https://docs.godotengine.org/en/4.4/classes/class_springbonesimulator3d.html) under the instance's Skeleton3D. Create one setting. Set the root and end to the first and last joints. Check every intermediate joint in order and match rest distances to lengths in metres. Extend the end bone along its imported local +Y axis using the last length. If import changed bone axes, transform the original glTF direction into the imported bone basis first.
2. Set the chain radius to strandRadius (default zero). For each collider add a [SpringBoneCollisionSphere3D](https://docs.godotengine.org/en/4.4/classes/class_springbonecollisionsphere3d.html) directly under the simulator. Set bone_name to the mapped bone, position_offset to the bone-local offset in the imported basis and radius to the sphere radius alone. Enable all child collisions for this setting. Omit spheres when colliders is absent.
3. Aim gravity down. Use gravity and stiffness as tuning references. For a starting drag fraction try 1 ? exp(?damping ? step_seconds). The native solver has different force scales and contact rules. Compare tip lag and recovery with the studio during walk and run, then tune strength and drag at the target update rate. Check the final segment and sweater clearance over two loops. Keep the baked animation alone if the simulator is unavailable.

### Unity rig draft preview

Install the embedded package and glTFast as above. Stage a single trusted buildRig output in a separate Assets folder. In a disposable scene select its manifest.json and choose **Assets > PlayDreams > Preview Rig Draft**. This editor command checks the default GLB bytes, parent and digest reference, then creates a scene copy. It trusts the host's settings validation. Ordinary catalog imports reject drafts. FBX companions are outside this preview.

For a saved biped map, check the root Animator on the scene copy for a temporary Preview Avatar. Verify Hips, Head, hands and feet against the saved names and inspect a retargeted T-pose and walk. The builder uses the imported local rest transforms and default muscle limits. Check the rest pose before relying on retargeting. The preview creates no Avatar asset. Undo before closing the disposable scene.

Repeat with Head cleared. Expect a warning and no new Avatar. Duplicate transform names, missing or renamed joints and invalid humanoid builds also skip assignment. Without a saved biped map the command leaves the imported Animator alone. Check both weight-only and spring drafts.

Only spring drafts add CharacterSpring. Inspect it on the selected copy. Compare revision to spring.id, parent to rev and glb to spring.glb. The component stores settings as single-precision values and names. Check chain order, segment lengths and signed collider offsets. Missing colliders mean no spheres and missing strandRadius means zero. Undo the preview and confirm the original prefab and catalog are unchanged.

This stub supplies data only. A runtime solver should resolve joint and collider names uniquely inside the instance, convert glTF bone-local offsets and +Y directions using the model importer's basis conversion once, and apply rotations after clip evaluation. Use the units above and compare walk and run with the studio before enabling secondary motion.

### Optional web rig player

Serve the trusted offline rig files together, preserving their relative paths. Bundle the two modules below with client/playback.js and client/spring.js at their package-relative locations. Supply the same Three namespace and GLTFLoader version as the viewer. The loader checks the spring parent and manifest GLB digest reference. It relies on the host for file integrity.

```js
import { loadCharacter } from "./server/exporters/load-character.mjs";
import { createRigPlayer } from "./server/exporters/web-rig.mjs";

const model = await loadCharacter("hope", "default", loader, manifestURL);
world.add(model.scene);
const player = createRigPlayer(THREE, model);
player.play("walk");
```

Use an absolute manifest URL. Keep unit scale in metres. Call `player.tick(deltaSeconds)` once before rendering each frame, with no second mixer on this instance. Use `play("run")` to switch clips, `seek(0.55)` to pause at 55%, `toggle()` to resume and `stop()` to restore the rest pose. The optional development load transform only exposes the model. The caller owns playback.

The disposable contact diagnostic also loads a second texture-free copy through the web loader using the saved spring revision. It compares every chain joint's world matrix with studio playback at each spring sample and after stopping, with a second Head in the scene to test collider isolation.

### Joint rest edits

For startRig or trusted job-rig, pass an edit such as `{"op":"rest","from":"Curl","points":[[0.0005,1.29,0.177],[0.03,1.19,0.19]]}`. Points are absolute head and tail in mesh bind space, Y up, metres. Use a joint with a joint parent, only joint children and near-rigid packed inverse binds. The shortest swing aligns local +Y to the new direction. The GLB stores the changed pivot, orientation and inverse bind. Tail length lives in revision inputs because a terminal glTF joint has no length field.

The job offsets packed STEP or LINEAR translation keys in parent space and rotates orientation keys in joint space. Moving a pivot can change skin motion on animated joints. For a branch, the job applies the inverse pivot and swing change to each direct child's local rest transform and translation and rotation keys. Deeper local transforms and descendant inverse binds stay unchanged. Scale keys stay untouched. Nonuniform scale or animated pivot offsets can cause drift. Reimport checks nine samples per clip. It rejects matrix differences over 1e-6 outside the branch or 5e-5 for descendants, and mesh coordinate or bound differences over 5e-5 metres. The edited bone itself is excluded from the matrix comparison. Rig > Edit bones > Adjust rest pose initializes the pivot and +Y direction from the inverse bind. The initial 8 cm display length is arbitrary. Show endpoints resets placement. The draft arrow follows the reloaded joint using the endpoint distance from lineage. The picker accepts leaves and branches with a joint parent, a unique name and only joint children.

### Selection weight jobs

Use the existing edit_rig job with a pinned legacy model, saved selection ID in selection and the lowercase SHA-256 of its JSON bytes in digest. Choose op paint with a unique bone name in bone and strength from 0.001 to 1, smooth for one pass over each vertex and its selected triangle neighbours, or normalize to repair positive totals. Paint blends towards full influence of the chosen joint. The strongest four weights survive and are rescaled to sum to one. Smooth shares neighbour sets across coincident UV copies. Vertices shared with unselected faces stay fixed, including coincident copies.

The worker requires a single packed primitive with float weights. Zero totals fail. Only normalize accepts non-unit source totals and every output must pass the whole-mesh check. Blender writes vertex groups and reimports the result. At nine samples per clip the worker checks all bone matrices and unchanged vertices within 1e-6 and bounds displacement by the original posed bounding-box diagonal. Inspect the selected area visually before approval. See [Offline rig export](#offline-rig-export) for the draft API.

Pass weightsOnly set to true to chainSmoke to exercise the selection controls on disposable Hope. The check creates three independent drafts, plays all seven clips on each and compares the parent bytes. Supply captures for the Tie heatmaps before and after painting at 35% strength.

### Quadruped map

For characters of kind **quadruped**, validate returns an empty humanoid array and a quadruped array of {slot, node} pairs. Save both arrays with the rig hash and allowed helpers. Preserve slot order and use null for unmatched joints. Older helper-only records acquire suggestions on read.

- Root controls the whole animal. Pelvis anchors the hind legs. Spine1 through Spine3 run towards the shoulders, then Neck1, Neck2, Head and Jaw.
- Tail1 starts at the base. Numbered tail names extend the list through the highest suffix up to the joint count. Unnumbered rigs start with one editable slot.
- FL, FR, HL and HR mean front or hind and the animal's left or right. Append Upper, Lower, Foot and Toe in that order. Foot is the paw or hoof base. Leave a missing toe blank.
- EarL, AntlerL, EarR and AntlerR identify attachment bases. Mapping does not change animation or create static bones.

The editor suggests exact slot names and common Quaternius and Tripo aliases. Check each suggestion against the moving heatmap. The fox uses separate IK foot joints. Numbered Tripo limbs assume front pair 0 and hind pair 1. Intermediate segments can remain outside the map. A partial map is valid. No assignment certifies gait or contact quality.

### Test pose review

Run poseSmoke from harness-patch/draft-smoke.mjs with the socketSmoke arguments and the pinned TransformControls file. This compares rest and scrubbed frames on disposable Hope and the bundled fox. The joint list uses saved assignments or initial suggestions. Rotation offsets are local XYZ angles in degrees and never enter exported data.

Humanoid presets assume an upright Y-up rest pose. They derive left and forward from the upper arms and aim each mapped segment through its parent frame. Crouch and Sit lower the hips to retain the lower ankle height and preserve foot orientation. These previews do not constrain foot contact or correct skin weights. poseSmoke checks six distinct Hope frames, repeatability, reset and clip handoff. Stress loop holds each pose for 600 ms and blends to the next over 900 ms with local quaternion interpolation and linear hip translation eased together. Feet may slide between poses. Without humanoid presets the loop uses rest and the current manual pose. Stop loop retains the displayed pose. Selecting a joint, dragging a ring or using a slider also stops looping. The smoke test clears Head on Hope and Tail8 on the fox in disposable maps and checks both after reload, including loop stop, reset and clip handoff.

Check stretch compares world-space edge lengths in the frozen pose and restored rest pose across skinned meshes. It counts unique index pairs per mesh that at least doubled and grew by at least 1 mm. The twelve largest increases are available for inspection. The line draws through surfaces. Face numbers identify the first incident triangle, and face and vertex numbers start at zero within the displayed primitive. Weights describe the four viewer influences. A large change warrants inspection before deciding whether to split geometry or edit weights.

### Filter weights on touching surfaces

Use a saved region with padding around the affected vertices. Pass an edit such as the following to startRig with the selection ID and its JSON digest filled in.

```json
{"op":"filter","selection":"<selection ID>","digest":"<SHA-256>","band":[0.4,0.6,0.7],"groups":[{"seed":10,"keep":[0,1]},{"seed":32,"keep":[2,3]}]}
```

Each seed is a primitive triangle index. Each keep list contains zero-based slots in the pinned skin's joints array. The flood crosses selected edges with identical endpoint positions, including UV splits. Point contacts stay separate. Choose one seed per connected surface and exclude connecting triangles from the selection. Shared vertex indices between groups, non-manifold edges on the flood and empty surviving weights fail the job.

The three increasing band values are local Y in metres. Above the lower cutoff the retained weights are normalized. From the middle height to the upper cutoff the filter blends linearly back to the original weights. Unseeded surfaces, selection boundaries and vertices outside the band stay fixed. Check lower cutoff deformation and moving contacts in preview. This operation has no dedicated browser controls.

### Animation measurements

Run animationSmoke from harness-patch/draft-smoke.mjs with the draftSmoke browser arguments. It opens the Animation deep link, sets and clears simulated travel, compares the contact estimates and checks trail removal and restoration at a held pose. Supply an existing captures directory for walk.png and run.png.

The mixer samples a copy of the loaded revision. Automatic contacts use up to 240 intervals per loop. The estimate sums horizontal distance within each continuous low interval, including wrapped contacts, and reports the longest path for each marker. Travel adds displacement along -Z to the clip. Toe markers use L_ToeBase and R_ToeBase. Estimated heels follow the corresponding Foot joint from a point below the ankle at rest. These are joint diagnostics, independent of skin deformation and procedural layers.

### Animation previews

The preview uses a temporary mixer and the normal transport. A fade starts at the beginning of each leg. The incoming action completes a whole number of cycles before the next transition. Warp integrates a linear speed ramp for deterministic seeks. The additive preview loops on the base duration and samples the second clip at its own rate. The upper mask uses the first recognized Spine or Spine01 bone and its bone descendants. Other naming conventions may leave the mask unavailable. Preview changes stay local. Foot measurements always use the individual clips.

The animationSmoke check also compares held frames with warp on and off, seeks across both legs, tests the Hope spine mask and verifies pixel restoration at zero weight and on stop. It writes fade.png and layer.png alongside the trail captures.

### Split clip comparison

Compare A and B uses two mixers on separate skeletons from the loaded revision. Both halves share the orbit camera, lighting and materials. Match cycle position maps the transport fraction to both durations. With matching off, B advances at the transport speed across A loop boundaries. Seeking sets both to the requested A time in seconds, wrapping B at its duration. Rechecking immediately aligns their phases. Stop restores the previous transport state.

animationSmoke checks the mean absolute RGB difference between equal-sized viewports in Chrome. Matching run frames must differ by less than 0.01 on a 0 to 255 scale to allow raster rounding. Run versus walk must differ by more than 1. The test also checks exact repeatability in the same viewport and writes compare.png.

The Animation photo check uses a separate skin and mixer with the viewer camera cropped to a square. The sheet samples up to eleven distinct playable clips, reserving space for transitions when possible. A single clip fills all twelve tiles. animationSmoke checks seven Hope clips, five transitions, nonblank tiles, shuffle and pixel restoration of a paused comparison. It writes sheet.png.

GET and POST events take id, rev, model sha and zero-based clip. POST requires the project generation, edit target, previous file SHA-256 (null initially) and record. Each events/<hex>.json stores up to 128 named markers in ascending seconds. The SHA-256 covers clip index and name, channel targets, interpolation and sample data. Reordering clips invalidates the association. Legacy tint records retain whole-model hashes for verification. Markers are local to the character and are not yet included in publish snapshots.

### Portrait jobs

The authenticated page posts job-render with the same reviewed id, rev, model, mask and uvHash pins as the tint host. A host enabling this provider must trust the entire self-contained GLB for Blender import. The isolated render operation receives glb and signal. It returns a transparent 384 by 384 RGBA PNG from CPU Cycles. The host decodes and repacks the image, stores it beside the job record under ctx.paths.jobs, and verifies its SHA-256 before returning base64 via job-image to the same actor. Keep the PNG with its job until retiring that job. Run renderSmoke from harness-patch/job-smoke.mjs with draftSmoke dependencies, enableCharacterJobs and the absolute Blender executable path in blender.

### Local retarget

The reviewed rig job host accepts job-rig with edit fields op=retarget, clip=Nod-v1, license=CC0-1.0, mapSha (saved map SHA-256 hex) and node (Head glTF index). Only the bundled motion is accepted. The worker script hash pins the source keys. The job requires an upright humanoid with unit-scale joint frames, one skinned mesh and a saved Head assignment. The host checks the complete original binary prefix and document, the added rotation samples and the licence. The revision retains the resolved assignment even after map changes.

Run node tests/rig-smoke.mjs "<absolute Blender executable>" "<absolute Hope GLB>" nod on the Windows worker host. This checks a disposable draft, lineage, clip list, model readback and unchanged source.

## Retarget recovery and split-head export

Call retargetSmoke from harness-patch/chain-smoke.mjs with the renderSmoke arguments. The disposable Hope check saves the suggested map, reloads during the running Nod-v1 job, checks the licence and mapped Head in the recovered draft, plays the new clip and compares parent bytes. Supply captures for retarget.png.

The splitHeadFixture in tests/builders.mjs uses separate skinned Body and Head nodes with one shared joint. Bob moves the joint and Speak animates jawOpen. validateExports checks all three outputs with the injected validator. Export accepts STEP and LINEAR scalar weights with one value per named position target per time sample. The viewer still excludes these files pending the Face playback check.

## Studio extensions of a game

A game adds its own look and settings without changing this plugin. `server/extensions.mjs` reads the extensions, `schemas/extension.json` is their format and `schemas/extension-versions.json` lists the API numbers this version supports. `extension-template/` holds the starting files for web and Unity; `studio-extension.mjs new` fills them in.

### Write extension.json by hand

For Godot, which has no template. Make `.playdreams/studio-extensions/local-wet-coat/extension.json`:

```json
{
  "api": 1,
  "id": "local-wet-coat",
  "label": "Wet coat",
  "engine": "godot",
  "dataVersion": 1,
  "fields": [
    { "key": "wetness", "type": "range", "label": "Wetness", "min": 0, "max": 1, "default": 0 }
  ],
  "preview": { "scene": "res://characters/{id}.tscn" }
}
```

The `id` is the folder's name and starts with `local-`. A field is `range`, `toggle`, `colour` (such as `#a0b1c2`) or `choice` (with `options`). `preview` is optional: without it, the settings can still be saved and published. `{id}` stands for the character. What the scene needs is in the [Godot addon](engines/godot/addons/playdreams_characters/README.md#pictures-in-the-studio).

### Changing the API

When a change breaks existing extensions, raise `current`, keep the old number in `supported` for as long as it works, and write what to change in `notes`. An update prints that note for each extension that needs it, already in its dry run. Never ship a ready-made effect in `.playdreams/engines/<engine>/studio-extensions/`.

Only install extensions you trust. The limits of the closed frame, and the accepted `preconnect` gap in Chrome, are in the [README](README.md#game-look).

## Face preview

Use pane=face on the character deep link. The viewer frames a Head or Face mesh, then falls back to an approximate Head joint view or upper model bounds. Front assumes the studio's default -Z facing direction. Controls match exact ARKit names across mesh primitives. Use Save expression to persist named weights separately from the GLB. The faceSmoke check also verifies camera presets, slider changes and restoration, unavailable controls and reload. Pass hope: true on a development checkout to test the unmodified legacy Hope revision in a disposable copy.

### Offline head split experiment

Pass a GLB Buffer to checkSplit in tests/head-split.mjs. The returned glb stays in memory. This probe expects one indexed primitive with dedicated views, float weights, one influence set and a Head joint. It assigns triangles averaging at least half their weight on Head and its descendants to Face. Both meshes share a skin. A static identity root wrapper can be removed from the mesh path. The seam array identifies Face vertex indices to pin during later morph work, including coincident UV copies. Review this heuristic on the actual character before authoring. No revision or publication is created.
Pass `compare: true` to faceSmoke to run the optional Hope comparison in the disposable Chrome session. The check samples rest, 21 evenly spaced times including endpoints for each clip, and two opposing local Head rotations (70 degrees around Y followed by 35 around X, then both signs reversed from rest). It reports maximum absolute world matrix component error, world vertex displacement and seam gap. The tolerance is 1e-6, with distances in metres. Supply an existing captures directory for paired source and split views. These measurements cover the unmodified skin before morph authoring.

Pass `compare: "mouth"` to faceSmoke for the legacy Hope mouth study. The disposable GLB adds left and right smile and frown targets on Face. The two-second MouthStudy clip moves through neutral, left smile, full smile, frown and neutral at half-second intervals. The browser samples one expression cycle per body clip. The vertex error excludes the affected region while weights are active. Displacement reports its maximum motion relative to the animated source. All seam copies stay pinned. The landmark coordinates assume this specific bind pose and scale. This experiment writes no revision and provides no open mouth or blink.

Pass `compare: "blink"` to faceSmoke for the Low study. It projects two eyelid masks from legacy Hope bind coordinates onto the original 2048-square atlas. The disposable viewer switches only the Face material between open, left, right and both closed. Each body clip gets a 120 ms blink at 30% of its duration, sampled at the usual 21 times. No morph targets are loaded. The test allocates full texture variants for comparison. This does not measure shipping memory or provide an exported blink driver.

Pass `compare: "expressions"` to faceSmoke for the disposable ExpressionStudy clip. It adds browInnerUp and paired browDown, browOuterUp and cheekSquint to the four mouth targets. The two-second sequence moves from neutral through a left smirk, a raised-brow smile and a lowered-brow frown, then back to neutral. Use the legacy Hope bind pose only. This study leaves the painted eyes open.

Face > In game uses the Shore and Chase reference distances below with the current viewport, loaded GLB, viewer Lighting selection and exposure. It preserves the original textured materials. No automatic LOD switch or project grade is available. The camera follows the animated head joint when identified and otherwise targets the rest bounds centre. Switch to Texture to recover the previous close view. Use the native crops below for pixel counts.

Pass `compare: "distance"` and an existing captures directory to faceSmoke for four native 1080p contact sheets. Both studies freeze each body clip at 30%. The camera faces the character from the front at 55 degrees vertical FOV, targeting the animated Head joint. Chase uses a 17 m horizontal offset and 4.3 m rise. Shore uses a 6.3 m range and 0.55 rad elevation. These are reference views under studio lighting. Each count compares the crop with its own open or neutral row and includes pixels where any RGB channel differs by at least 12 of 255. Inspect at 100% for readability. Counts measure contrast changes only.

Pass `compare: "contrast"` for the same four sheets with brighter closed lids on Low and painted smirk, smile and frown overlays on Medium. The neutral and open rows keep the original texture. Only the Face material switches at the sampled poses. The masks assume legacy Hope and do not interpolate or export. Compare the contrast- prefixed files with the distance run at native scale.

Pass `compare: "opening"` with a captures directory to compare three painted ellipses on the neutral Medium head. The width is 66 mm and the heights are 12, 26 and 42 mm in bind space. All three share a feathered skin patch. Pixel counts include that patch relative to the original texture. The two sheets use the same cameras and timing as the contrast study. This is a texture experiment without jaw motion or export.

Pass `compare: "controls"` to faceSmoke for paired and asymmetric controls on the disposable ExpressionStudy head. Shape normalizes peak position displacement per primitive across the last edited targets, independent of slider strength. It restores the original geometry and materials on exit. Global shapes remain global when a side is selected.

### Expression storage

GET poses accepts id, rev and sha. POST poses requires the same query, generation and checkout safeguards as events. Submit previous, replace (null for a new entry or the selected pose digest), pose and image. Only manual saves are enabled. Each character stores immutable face/poses/<sha256>.json records and a <model digest>.library.json index with up to 64 pointers and 128 px JPEG previews. Changes to the GLB start a separate library pending review. No pose is automatically published.

Use ARKit names and absolute weights in [0,1]. Omitted channels default to zero. Head angles are local degrees in [-45,45]. Postmultiply the reference quaternion by turn about Y, nod about X and tilt about Z in that order. Blend linearly or add a scaled second pose and clamp each field. The controls smoke uses a temporary Git checkout and tests persistence, the midpoint, head rotation and restoration.

Face timeline previews 1 to 10 seconds of local keys. It samples smoothstep interpolation every 10 ms and loops a body action without morph channels on the same mixer as absolute weights and an optional additive head quaternion. Head angles use local YXZ order from identity. The browser smoke compares Turn against 20 matched weight-only samples, verifies a 20-degree local nod on the animated head, and checks endpoint scrubbing, deletion and playback.

GET face-clips takes the poses query and returns up to 64 named clips per model. Add clip=<digest> to resolve one clip and its pose snapshots. POST face-clips uses the poses write checks with previous, name, keys (time, weights and head), visemes and blinks. Immutable face/clips/<sha256>.json records reference face/poses snapshots by digest. Times use seconds on a 100 Hz grid over dur (whole seconds from 1 through 10, default 4).

An optional capture object stores device "webcam", channels (unique ARKit names excluding tongueOut) and up to 601 samples. Each row contains an increasing integer millisecond offset followed by one score from 0 to 1 per channel in the listed order. Supply unmirrored subject sides. Playback linearly interpolates scores, holds endpoints and replaces matching base weights before speech and blinks. Missing channels retain base values. The browser test injects a synthetic 30 Hz ramp into the save request. See the optional webcam test below. The body layer is independent. Each save needs a unique name. This version supports local playback only.

### Local webcam tracking

After recording, check the Webcam message before saving. It counts processed frames without a detection and gives the first affected clip time after retiming. Scrub there to check for unintended resets to zero. This feedback lasts only in the editor. Saved scores alone cannot distinguish a missed face from a neutral pose.

With the participant's consent, open Face timeline → Webcam on an editable Low eye atlas. Check **Guide me through 10 s of blinks** and select **Record guided take**. Follow the prompts with your own left and right eyes. Start with no timeline blinks for an isolated comparison. A successful take sets the duration to ten seconds and replaces the recording while preserving other layers. Cancellation leaves the original duration and recording intact. Only eyeBlinkLeft and eyeBlinkRight are retained on Low. Review detection losses, save under a new clip name on that revision and use its digest for the Low draft. Baked takes remain read-only.

Use `cameraTest: true` with `compare: "atlas"` in faceSmoke to exercise a canvas stream with scripted blink scores over Hope's walk. The test checks that the save contains only the two blink channels, reloads the clip and builds a Low draft from the saved digest. It reopens the draft in Chrome and compares both previews against the expected RGBA pixels at 2, 5, 9 and 10 seconds and back at zero. Bone world matrices must match between previews at each point.

Supply paths.jobs and authenticated binary GET vision?asset=vision|loader|wasm|model. The patch uses the existing binary response path. The server downloads each fixed file on first use, verifies SHA-256 before installation and on each read, and caches it under paths.jobs/vision. The browser needs a secure context, module workers, blob module imports, WebAssembly and OffscreenCanvas with WebGL. No camera frames cross the network. The worker processes one fresh bitmap at a time. Results use a 0.5 exponential smoother, reset on loss, with elapsed frame times scaled to clip duration. No detected faces leaves the previous recording intact.

Pass cameraTest: true to faceSmoke for the network-dependent Chrome test. It uses a canvas stream and checks real worker inference on blank frames, then substitutes known jaw scores on worker output for the remainder of a ten-second take. Checks include replay after save, automatic shutdown and cancellation. This does not validate real facial accuracy.

### Offline face clip export

Inspect `omittedChannels` on each draft receipt. The `blinks`, `visemes` and `capture` arrays list unique ARKit names requested by those tracks but absent from the saved base weights. An empty array means the track requested no missing channels. Recorded channels count even if all their samples are zero. These omissions also apply during timeline playback.

Call `await adapter.buildFace(ctx, query)` with the same URLSearchParams as a saved clip read (`id`, `rev`, model `sha` and `clip` digest). The result contains GLB bytes in `glb`, their `sha256`, the source digests in `model` and `clip`, and `headOffsetOmitted`. This builds in memory and never installs or approves a game export.

The new animation uses the saved name and samples the viewer curves every 10 ms through the endpoint. Play it alongside a body animation. The weights channel addresses one unambiguous face mesh. Duplicate animation names and mismatched targets fail. Atlas changes and local head offsets travel separately.

### Local head rotation

For morph and atlas takes, inspect the verified GLB root's extras.headOffset (schemas/head-offset.json). A nonzero take needs one joint named Head, prefixed with a colon, underscore or mixamorig as applicable, in the face mesh's skin. Matching ignores case. A missing or ambiguous binding sets headOffsetOmitted and leaves the face take playable. Zero offsets need no track. An existing headOffset blocks writing a second offset.

Match name to the take and node to the original glTF joint index. Verify skin membership, unit quaternions and dur * fps + 1 frames before playback. The local xyzw samples include both endpoints at 100 Hz. At each seek, evaluate the body first, using the rest rotation for an unanimated joint. Spherically interpolate adjacent offsets at the clamped face time. Postmultiply the fresh local body quaternion by this offset. On stop, restore the body pose. Never feed the previous output back as input.

Use applyHeadOffset(track, seconds, bodyXYZW) from client/head-offset.js in glTF coordinates. Convert bases consistently if the host changes axes. Standard glTF rotation channels are absolute, so this metadata needs a driver. Unity head offset playback is still pending.

For web playback, bind one headOffsetDriver per character instance. Resolve the joint from the loader's original node index mapping on that instance. With a glTF scene in its original axes and a body mixer, use the following sequence.

```js
import { headOffsetDriver } from "./client/head-offset.js";

const head = nodesByIndex.get(track.node);
const driver = headOffsetDriver(track,
  () => head.quaternion.toArray(),
  q => head.quaternion.fromArray(q));

function seek(faceSeconds, bodySeconds) {
  driver.seek(faceSeconds, () => mixer.setTime(bodySeconds));
}
function stopFace() {
  driver.reset();
}
```

The callback runs after the driver restores the previous body rotation. Keep the mixer update inside this callback even when the body time repeats. Omit the callback for a static pose. Wrap faceSeconds only when looping the take. Reset before stopping the body mixer, switching takes or releasing the model. The faceSmoke test compares mixed nod, turn and tilt with the browser's Turn preview and checks recovery of the body pose.

### Godot head playback

Import the reviewed GLB with character_import.gd. Inspect playdreams_head_offset on the imported root. Its name identifies the face take. Match node against the original GLB skin joints and resolve that joint to the imported Skeleton3D bone on this instance. A source node index, a skin slot and a bone index can all differ. Use this driver for unchanged glTF joint-local axes. If retargeting changes the rest axes, convert the offsets into the new local basis first.

```gdscript
const HeadOffset = preload("res://addons/playdreams_characters/head_offset.gd")
var motion := HeadOffset.new()

func start_take(root: Node, skeleton: Skeleton3D, reviewed_bone: int) -> bool:
	# Split-head fixture with the original joint at glTF node 3
	return motion.bind(root, "Greeting", 3, skeleton, reviewed_bone)

func sample_take(seconds: float, player: AnimationPlayer, body_time: float) -> void:
	motion.seek(seconds, func(): player.seek(body_time, true))

func stop_take() -> void:
	motion.reset()
```

For harness verification, set the body player to manual updates and start Turn. Evaluate the body inside the callback so it runs after the previous offset is removed. For a static pose omit the callback. Hold Turn at 0.5 s and sample the 30 degree Greeting fixture at 1, 0.5, 0.5 and 0 seconds. Expect local nod angles of 30, 15, 15 and 0 degrees after the body turn. Stop mid-take and compare with Turn alone. Confirm another instance stays unchanged. Reset before releasing the skeleton or changing animations.

### Unity head playback

CharacterImporter reads the head track from the verified GLB before choosing a prefab, including when using FBX. Check entry.headOffset for the requested take and map its original glTF node index to the head Transform of the instantiated prefab. Confirm the mapping against the source skin. In the split-head fixture node 3 is joint slot 1.

Choose MirrorX when the importer reflects local X, or MirrorZ when it reflects local Z. These settings assume the other two local axes are unchanged. For a reoriented FBX rest pose or retargeted skeleton, first provide a conversion specific to that rig. Leave playback disabled if the mapping is uncertain.

```csharp
// Example for the Greeting fixture with a confirmed X reflection.
var motion = instance.AddComponent<CharacterHeadOffset>();
if (!motion.Bind(entry.headOffset, "Greeting", 3, head, CharacterHeadOffset.Basis.MirrorX))
    throw new System.InvalidOperationException("Check the head track and joint mapping.");

// Each frame, evaluate a manually driven body graph inside the callback.
motion.Seek(faceSeconds, () => graph.Evaluate(deltaSeconds));
// On stop, before changing the animation or returning the instance to a pool
motion.Restore();
```

Use one component per instance. Seek restores the previous local rotation before evaluation. Omit the callback only for a static pose. For harness verification, hold Turn at 0.5 s and sample a 30 degree nod at 1, 0.5, 0.5 and 0 seconds. Expect local X offsets of 30, 15, 15 and 0 degrees for MirrorX and the opposite signs for MirrorZ. Repeat with mixed axes and compare against the reflected glTF pose. Stop mid-take and check that Turn alone remains and a second instance has stayed unchanged.

### Face MCP browser check

Pass the patched playdreams-mcp/action-registry.mjs module namespace as registry to faceSmoke in a dedicated run. The check uses toolsFor and invoke with a simulated link in a disposable Git checkout. It reads a browser save, writes a manual pose and a ten-second take, then reloads the Face tab and compares the displayed jaw with the exported GLB at 100 Hz. The maximum allowed absolute weight error is 0.00001. This skips live link authentication and camera input.

### Low eye atlas preview

Use `eyeAtlasDriver(cutoff, setLids)` from `client/face.js` per head. Calibrate the cutoff in (0, 1] for the take. Call `seek(base, cues, seconds)` with the sampled pose and the same cues as `layerPose`. The callback receives the initial mask and each change. Zero opens both eyes, 1 closes the character's left eye, 2 closes the right and 3 closes both. Use separate head textures and call `reset()` on stop. Virtual blink weights stay local to this preview.

For a disposable Low study, bind exactly one textured mesh node via glTF node extras.eyeAtlas with left and right masks and a numeric cutoff. Each mask is a nonempty array of [pixel, opacity, red, green, blue] rows in the base colour image. Use a zero-based row-major pixel index from top left, opacity in [0,1] and RGB in [0,255]. The panel uses this experimental layout only on models without ARKit shapes. The head receives a temporary material and generates closed textures on demand. Stop returns to rest and leaving Face restores the original material. Use compare set to "atlas" in faceSmoke to reproduce the temporary split and walk check. The same binding is the input for a Low draft.

### Low draft playback

Open the draft revision in Face and expand Face timeline. The baked take is read-only. Play works with Rest pose or a body layer. Stop resets the cursor and opens both eyes. To change cues or duration, return to the source revision and export a new draft. The atlas smoke test reopens a disposable Winks export, checks each eye against the original texture and compares walk bone matrices before and after export.

For a morph draft with headOffset, Face opens the baked take when exactly one clip matches the take name and contains a single morph weight track lasting 1 to 10 whole seconds. The joint and sample checks also apply here. The last frame holds during scrubbing. Edit expressions opens a separate timeline. View baked take returns to the exported motion without discarding unsaved keys. Drafts without headOffset open the editor directly.

Run faceSmoke with compare set to "morph-greeting" to check the jaw against the GLB weight accessor and the local rotation against the head offset driver. Select Greeting directly in the viewer for a solo take, or use Play B as face over A to layer it over Turn. The smoke compares both modes with Face at the same five samples, including a reverse seek from the endpoint. Rest pose clears the solo take. Stop preview restores Turn at 0.25 s. Face also checks Stop and an unsaved expression key across mode switches.

When the Low take also contains headOffset, Face applies the local rotation after each body sample and restores the underlying pose before the next seek or Stop. The take name, duration, sample rate and original head node must match. A warning indicates that only the lids can play. Run faceSmoke with compare set to "greeting" to compare the blink and local joint rotation over Turn with exported playback, including a reverse seek and Stop.

Save a take with empty pose weights on a zero-morph GLB, then export it with char_face_clip. All three adapters preserve the same GLB. A receipt with playback set to "eye-atlas" identifies this format. The sole bound node owns extras.eyeAtlas (schemas/eye-atlas.json). Its single primitive supplies the material, base colour image and texture coordinates. Keep changes local to that node even if another mesh shares the material. The draft retains the masks and cutoff and adds playback version 1. Each draft carries one take.

Use playback.name to select the take. At elapsed seconds t in [0, dur], read frames[floor(t * fps)] with step interpolation. There are dur * 100 + 1 entries including both endpoints. Each entry uses the two lid bits above, already thresholded after combining capture and blink cues. Start from the open image for each state, apply left then right in row order, blend each RGB byte toward the mask value by opacity and round to the nearest byte (ties to even). Preserve alpha. Restore open on stop. The track adds no glTF animation channels. Standard viewers and the shipped engine importers need a driver to play it.

Import eyeAtlasPlayback from client/eye-atlas.js for a renderer-independent reference implementation. Create one player per head with eyeAtlasPlayback(playback, setLids). Call player.seek(seconds) using the face timeline clock and player.reset() on stop. Both return the lid bits. The callback receives the initial state and changes only. The player clamps finite times to the endpoints. Loop the clock in the caller if desired. When porting, compare the nearest tick divided by fps with the requested time and step back one tick if it lies ahead. This avoids a late transition at decimal boundaries such as 0.29 seconds. The caller supplies the texture changes.

#### Web example for a shared atlas

Copy client/eye-atlas.js alongside the web player. Pass the decoded base colour image and the bound node's extras.eyeAtlas. Use the returned canvas only on a private copy of the head material. Keep the original texture on the body. Let invalidate mark the head texture for upload after each change. Match the original UV channel, orientation, colour space and sampling settings.

```js
import { eyeAtlasPlayback, eyeAtlasPixels } from "./eye-atlas.js";

function webLids(image, atlas, invalidate) {
  const {width, height} = image;
  const canvas = Object.assign(document.createElement("canvas"), {width, height});
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  const open = ctx.getImageData(0, 0, width, height);
  const player = eyeAtlasPlayback(atlas.playback, bits => {
    const frame = bits
      ? new ImageData(eyeAtlasPixels(open.data, atlas, bits), width, height)
      : open;
    ctx.putImageData(frame, 0, 0);
    invalidate();
  });
  return {canvas, ...player};
}
```

Call seek with elapsed face seconds after binding the canvas. On stop call reset. On unload restore the original material and release the private texture and material. For direct texture uploads, eyeAtlasPixels takes a packed, top-first RGBA8 Uint8Array or Uint8ClampedArray and returns a fresh Uint8ClampedArray. Use validated masks from the draft.

### Godot Low eye playback

Follow the Godot snapshot import steps above with a reviewed atlas GLB. Keep the albedo lossless, readable, uncompressed in memory and at the original resolution. The import script reads the GLB JSON chunk after the manifest and digest checks. On the imported root, playdreams_eye_atlas stores the original node index, optional name and atlas dictionary. Use the index to identify the head in the source GLB. Resolve the corresponding MeshInstance3D explicitly on each scene instance, especially if names repeat or change during import.

~~~gdscript
const EyeAtlas = preload("res://addons/playdreams_characters/eye_atlas.gd")
var lids := EyeAtlas.new()

func start_face(character: Node, head: MeshInstance3D) -> bool:
    if not lids.bind(character, head):
        return false
    lids.seek(0.0)
    return true
~~~

Bind once per head. Use a single surface with a BaseMaterial3D and no whole-mesh override. If binding fails, check root metadata, head selection, texture import settings and mask bounds. The player duplicates the surface material and lazily caches up to three closed textures. The open state uses the original texture.

Call lids.seek(elapsed_face_seconds) after every playback update or scrub. Use the absolute face clock even when the walk loops sooner. The last sample holds until reset or another seek. Wrap the clock at the take duration for looping. Call lids.reset() on Stop to open both eyes even if frame zero is closed. Call lids.release() before rebinding or unloading to restore the previous surface override.

Harness check with two instances of Winks. Seek one to 0.20, 0.60, 1.00 and 1.08 seconds. Expect left, right, both and open. Seek backwards, stop mid-blink and release. Confirm the body and second instance keep their original albedo throughout and that walk poses match at the same body times.

### Unity Low eye playback

Import a reviewed Winks snapshot through the Unity catalog steps above. The importer reads masks and final frames from the verified GLB even when the prefab comes from the FBX companion. Use entry.eyeAtlas.node and nodeName to identify the original head. Resolve its renderer explicitly on each instance. The node index refers to the GLB, so hierarchy order can differ.

Use a single material with a readable, uncompressed sRGB base texture at original resolution and orientation. Verify these settings separately on FBX. Select the shader's base colour texture property. The example assumes _BaseMap. Avoid any property block overriding that slot.

~~~csharp
// In play mode, with the reviewed head renderer and its catalog entry
var lids = head.gameObject.AddComponent<CharacterEyeAtlas>();
if (!lids.Bind(entry.eyeAtlas, "_BaseMap"))
    throw new System.InvalidOperationException("Check eye track, head and texture settings.");
lids.Seek(0.0);
~~~

Call Seek with absolute double-precision face seconds on playback and scrubs. Wrap time at entry.eyeAtlas.duration for loops. Open() resets both eyes on Stop. Release() restores the material and frees private textures before rebinding. Destruction also releases them. The player caches up to three closed states and flips mask row indices for bottom-first pixel storage.

Harness check with two instances of Winks and a shared body texture. Seek one to 0.20, 0.60, 1.00 and 1.08 seconds and expect left, right, both and open. Check the upper and lower rows against the web preview. Scrub backwards, stop mid-wink and release. Confirm the body, second instance and walk pose stay unchanged at each matching body time.
