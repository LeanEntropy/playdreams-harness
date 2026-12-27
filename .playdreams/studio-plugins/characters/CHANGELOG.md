# 3D Character Studio changelog

## 0.170.0 - 2026-12-24

- **Layout:** the model, play bar and tabs stay in view on a laptop with the chat open. The stage has front, side and back views, spin, zoom and reset, and marks the view it is in. The first view fills the free part of the stage and keeps every clip in the picture where it can.
- **Clips:** the Animation tab lists every clip. Step by frame, type a frame, set speed and Loop, or use Space and the arrow keys on the stage.
- **Drafts:** Workspace and Draft switch at the same moment, so one frame can be compared before and after an edit.
- **Unsaved edits:** opening another character, version or tab asks first when that would lose work, and marks the character you are editing.
- **Messages:** a missing, changed or unreadable model says so, with Try again where that can help.
- **Save image** downloads the stage as a PNG.
- **Face** frames the whole head, ears and muzzle included, on characters without a separate head mesh.
- **Game look:** a game can add settings for its own effects under `.playdreams/studio-extensions/`. In a three.js game the effect runs live on the stage. Publishing writes the values into the manifest, and the Godot and Unity runtimes read them.
- **Sketchfab:** in a project with a studio extension, a model opens on Sketchfab in a new tab instead of inside the page.
- The Unity catalog, the Godot addon and the manifest schema gained extension values. Games that keep the 0.169.0 runtime still import the new manifest and ignore them.
- **Unity picture:** with the editor open, Refresh on the stage draws the game's own prefab with the current settings. The badge names the published version, warns about an older one and says when the picture is out of date.
- **Godot picture:** on Windows, Refresh draws the game's own scene in a hidden, protected Godot that cannot change the game. It stays open while Game look is in use and closes after 5 minutes without a picture. **Import in Godot** imports the game, only on your click.
- **Fixed in Godot games:** clips keep their small body movements. Godot's import removed them from models whose armature is scaled by 100, by up to 15 cm on the fox. Update the addon with `characters-engine.mjs install`, then **Reimport** each character. This affects every earlier version.
- **Windows checkouts:** an unedited engine file is updated even when git changed its line endings. Before, the import script could look edited and stay old.
- **Jen's tools:** `char_extensions` reads the settings, `char_extension_preview` draws one picture in Unity or Godot.
- Since harness v1.212.0: publishing again with an unchanged model updates sockets, loadouts, springs and face clips in a Godot game, and a harness update no longer overwrites a file you edited in this folder.

## 0.169.0 - 2026-12-15

- The viewer box is resizable: drag its right edge, bottom edge or corner, or use the arrow keys on a focused handle (Shift for bigger steps). The toolbar adds S, M, L, Fit and reset. The default is 600 × 520 and the size is saved in this browser. In the PlayDreams harness the default is Fit, the size stays under `cs.viewerSize` and a double-click on a handle resets to Fit.
- Rebased the harness patch on PlayDreams 1.203.0. It now also restores the studio chat after page moves (the kept generation was `Number(nonce)`, which is NaN), loads the chat as its own module on every page, and stops gallery reads stalling the host on `git status` (matching instead of traditional, stale-while-revalidate, per-path memo).

## 0.168.0 - 2026-12-15

- Removed the Subjects breadcrumb from Sprites. The real server test checks both tabs.
- Added Set up viewer to recover missing viewer files after an upgrade. Included HANDOFF.md in the ZIP.

## Requested next

- Add a Blender-style rotation gizmo inside the viewer for bones, sockets and items, with red, green and blue axis rings, a white view-axis ring and a trackball sphere.

## 0.167.0 - 2026-12-15

- The tab uses the Art Studio banner, theme and action buttons. The library, viewer and inspector share the available width beside chat.

## 0.166.0 - 2026-12-15

- Parts compares saved labels with the original suggestion, highlights changed faces and downloads a reviewer’s acceptance report.

## 0.165.0 - 2026-12-15

- Added a guided ten-second webcam take with prompts for blinks and individual winks.

## 0.164.0 - 2026-12-15

- Added a game-distance expression review in Face. Rate available presets and download a CSV with the revision, model digest and applied weights.

## 0.163.4 - 2026-12-15

- Fixed MCP startup by registering the char and sketchfab groups. Added a disposable real-server check for the full plugin tool list and Characters page.

## 0.163.3 - 2026-12-15

- Recorded blinks now preserve exact millisecond timestamps and sampled scores at the Low eyelid cutoff in preview and new drafts.

## 0.163.2 - 2026-12-15

- The Low browser test now reopens a draft baked from a saved scripted recording and checks eyelid pixels and walk poses against the editable preview.

## 0.163.1 - 2026-12-15

- Webcam review shows how many processed frames missed the face and where to scrub to the first miss.

## 0.163.0 - 2026-12-15

- Low heads with an editable eye atlas can record left and right blink scores directly from the Face timeline and replay them over body motion.

## 0.162.1 - 2026-12-15

- Low preview and newly exported takes now close both lids on timeline frames that exactly meet the blink cutoff.

## 0.162.0 - 2026-12-15

- Selecting a baked morph take in the viewer now plays its exported head rotation alongside the facial weights. Choosing Rest pose or another clip clears the rotation.

## 0.161.0 - 2026-12-15

- Animation now plays the exported head rotation with a baked morph take when you choose Play B as face over A. Stopping restores the previous body pose.

## 0.160.0 - 2026-12-15

- Face now plays a baked morph take with its exported head rotation over a body clip. Switch to Edit expressions and back without losing timeline keys.

## 0.159.0 - 2026-12-15

- Fixed missing head motion when replaying a baked Low eye atlas take in Face. Added a Chrome regression check for Greeting over Turn.

## 0.158.0 - 2026-12-15

- Added a Low Greeting fixture that checks simultaneous eye atlas and head offset playback across all three export profiles.

## 0.157.0 - 2026-12-15

- Unity catalogs now preserve the face take and original head joint before FBX selection. Added per-instance head playback with explicit X or Z reflection and body pose restoration.

## 0.156.0 - 2026-12-15

- The Godot importer preserves the original head joint and face take. Added a per-instance local rotation driver with seek and reset.

## 0.155.0 - 2026-12-15

- Added a head offset driver that restores the local body rotation before updates and on reset. Checked mixed-axis playback against the Face timeline in Chrome.

## 0.154.0 - 2026-12-15

- Face drafts preserve local head rotations on an unambiguous skin joint. Added a neutral playback helper and tests for composing offsets with animated poses.
- Included the missing eye atlas schema in the ZIP and checked the release against every manifest pin.

## 0.153.0 - 2026-12-15

- Unity catalog entries retain the Low eye track from the verified GLB. CharacterEyeAtlas plays independent winks on a private head material and restores the original on release.

## 0.152.0 - 2026-12-15

- The Godot addon retains the baked Low eye track on import. Bind the player to the reviewed head and seek either lid independently while body animation runs.

## 0.151.0 - 2026-12-15

- Face and external players can now use the same RGBA8 eye mask helper. Each state preserves alpha and leaves the shared source texture untouched.

## 0.150.0 - 2026-12-15

- Face now replays a baked Low eye atlas take at its saved duration. Scrub either eye alongside a body clip or stop to restore open eyes. Edit cues on the source revision.

## 0.149.0 - 2026-12-15

- Added a standalone step sampler for exported eye atlas tracks. It supports reverse seeks, holds each frame until the next tick and restores open eyes on reset.

## 0.148.0 - 2026-12-15

- Morph-free Face drafts now carry independent eyelid masks and a 100 Hz playback track on the bound head node. All profiles preserve the track. Runtime texture switching still needs a consumer.

## 0.147.0 - 2026-12-15

- Face now previews timed and automatic blinks on morph-free heads with explicit eye masks. Stop restores the open texture. Draft exports still omit atlas playback.

## 0.146.0 - 2026-12-15

- Added Shore and Chase distance previews to Face with head tracking over body clips and restoration of the close camera.

## 0.145.0 - 2026-12-15

- Added a seekable eye atlas driver for independent winks and timed blinks on heads with no morph targets.

## 0.144.0 - 2026-12-15

- Face draft exports now list the blink, viseme and recorded channels that the saved pose cannot drive.

## 0.143.0 - 2026-12-15

- Added a Chrome check that saves a pose and a ten-second clip through the patched MCP registry and compares draft GLB playback with the Face timeline.

## 0.142.0 - 2026-12-15

- Added a fixed-pose mouth opening comparison at chase and shore distances for legacy Hope.

## 0.141.0 - 2026-12-15

- Added MCP face inspection, pose and clip libraries, pose mixing and immutable GLB draft export.

## 0.140.0 - 2026-12-15

- Add an optional Hope distance comparison with brighter closed lids and painted mouth shapes. The changes remain confined to test renders.

## 0.139.0 - 2026-12-15

- Bake a saved face clip into a GLB draft on all three profiles. Only morph weights animate in the new clip. Existing body clips stay intact.

## 0.138.0 - 2026-12-15

- Record and replay local webcam scores with MediaPipe in a worker, smoothing and tracking loss handling.

## 0.137.0 - 2026-12-15

- Set a face clip length of 1 to 10 seconds and replay timestamped facial scores. Camera input is still pending.

## 0.136.0 - 2026-12-15

- Save and reopen named face clips with immutable pose snapshots, blink times and speech cues.

## 0.135.0 - 2026-12-15

- Added a selectable weight graph, editable blink peaks, seeded auto-blinks and 15 visemes to the Face timeline preview.

## 0.134.0 - 2026-12-15

- Added a four-second face timeline preview with eased pose keys, looping body motion, additive head angles and a camera that follows the head.

## 0.133.0 - 2026-12-15

- Added 13 adaptive starter expressions, local head rotation, immutable saved poses with thumbnails and tags, and two-pose blending and addition.

## 0.132.0 - 2026-12-15

- Added linked and independent Face controls, unlit albedo and wireframe displacement previews.

## 0.131.0 - 2026-12-15

- Added native-size chase and shore comparisons of Hope's blink and expressions across seven clips.

## 0.130.0 - 2026-12-15

- Combined five brow shapes and two cheek lifts with the offline Hope smile and frown study.

## 0.129.0 - 2026-12-15

- Added an offline Low blink study with independent eye masks on the legacy Hope atlas.

## 0.128.0 - 2026-12-15

- Added an offline Hope smile and frown study with a two-second morph clip and animated seam checks.

## 0.127.0 - 2026-12-15

- Added a browser comparison of the split and original Hope across seven clips and two head poses, with paired close-ups.

## 0.126.0 - 2026-12-15

- Added an offline shared-skin head split experiment with source corner, vertex, skin and animation checks.

## 0.125.0 - 2026-12-15

- Face playback supports additive head rotation over a moving body, alone or alongside absolute morph weights. Chrome checks the world transform, seam and skinned tip across the loop.

## 0.124.0 - 2026-12-15

- Face adds three head views and a temporary rest pose preview with 52 grouped ARKit controls. Unsupported shapes are disabled.

## 0.123.0 - 2026-12-15

- The viewer plays named position morphs. Animation can layer a weight-only clip over a body clip. Chrome checks the shared seam, body transforms, jaw displacement and restoration after preview.

## 0.122.0 - 2026-12-15

- Verified retarget recovery and playback after reload in Chrome. Export profiles now preserve LINEAR and STEP morph-weight clips on named position targets. The main viewer still excludes morphs.

## 0.121.0 - 2026-12-15

- Added the CC0 Nod-v1 Blender retarget draft with saved humanoid Head mapping and licence lineage.

## 0.120.0 - 2026-12-15

- Render a workspace portrait in Blender from Overview. The card recovers the running or completed job after a tab reload.

## 0.119.0 - 2026-12-15

- After a reload, Rig checks the pending job and offers the completed draft for review. Local bake, repair and rig cards report unexpected Blender exits.

## 0.118.0 - 2026-12-15

- Animation can edit and save per-clip event markers on workspace models. New tint revisions record individual clip hashes.

## 0.117.0 - 2026-12-15

- Added a 12-frame photo check for embedded clips and crossfades with Shuffle and labelled sample times.

## 0.116.0 - 2026-12-15

- Added a shared-camera split view for two clips with matched cycle positions or independent loop lengths.

## 0.115.0 - 2026-12-15

- Added repeatable, scrubbable crossfades with optional speed warp and reference-relative additive previews with live weight and an optional spine mask.

## 0.114.0 - 2026-12-15

- Animation displays Hope's fixed mixer measurements alongside independent height-based slip and moving toe and estimated heel trails.

## 0.113.0 - 2026-12-15

- Added the Hope walk and run slide fixture to the playback module. It measures horizontal toe drift over six fixed contacts on a separate mixer. Viewer controls are pending.

## 0.112.0 - 2026-12-15

- Added a selection weight filter with separate joint sets for touching surfaces and a vertical fade. Available through rig jobs and all draft exporters.

## 0.109.0 - 2026-12-15

- Unity rig draft previews build a temporary humanoid Avatar from saved assignments and imported rest transforms. Incomplete maps leave the scene copy available for inspection with a warning.

## 0.107.0 - 2026-12-15

- New head chains use smaller shoulder spheres to reduce upper strand stretch during running. Saved revisions retain their collider sizes. The motion probe reports the peak edge, clip time, lengths and maximum tip offset.

## 0.106.0 - 2026-12-15

- All three offline rig exporters carry saved humanoid slots into the baked skeleton by joint name. Unmatched slots stay empty.

## 0.105.0 - 2026-12-15

- Rig → Test pose → Check stretch highlights stretched edges and shows each endpoint's bone weights.

## 0.104.0 - 2026-12-15

- Rig → Game skeleton previews the proposed biped hierarchy, hand sockets and weighted removal candidates. Mapped joints and checked helpers are excluded.

## 0.103.0 - 2026-12-15

- Rig → Test pose adds a stress loop through mapped presets. On rigs without presets, rotate joints to loop a custom pose from rest. Stop freezes the pose for inspection.

## 0.102.0 - 2026-12-15

- Rig adds six humanoid test poses using mapped joints. Switching presets starts from rest. Reset also restores hip height.

## 0.101.0 - 2026-12-15

- Rig previews local rotations on mapped joints with a gizmo and degree sliders. Reset and playback restore all touched joints.

## 0.100.0 - 2026-12-15

- Rig and char_validate support editable quadruped assignments with numbered tails, four legs, ears and antlers. Older helper preferences still load.

## 0.99.0 - 2026-12-15

- Rig saves humanoid slot assignments and intentional helper joints per workspace model. Validation reports remaining unused joints in the studio and char_validate.

## 0.98.0 - 2026-12-15

- All three export profiles now preserve baked paint, smooth and normalise drafts without a spring revision. Web and Unity draft previews accept these models. Chain exports still require the reviewed spring ID.

## 0.97.0 - 2026-12-15

- Added paint strength, smoothing and normalisation controls for saved selections in Rig. Draft review keeps the chosen bone and camera for comparison.

## 0.96.0 - 2026-12-15

- Added local paint, smooth and normalise jobs for saved regions. Rig controls are pending.

## 0.95.0 - 2026-12-15

- Adjust rest poses for joints with children in Rig. The Chrome smoke test drags the tail of Hope's Tie joint and checks the resulting draft.

## 0.94.0 - 2026-12-15

- Rest jobs now compensate direct child transforms and animation keys when moving or rotating a joint with children. The Rig picker still lists terminal joints.

## 0.93.0 - 2026-12-15

- Place terminal joint heads and tails with the Rig gizmo or XYZ fields. Inspect the saved axis during playback.

## 0.92.0 - 2026-12-15

- Adjust terminal joint positions and directions in immutable rest-pose jobs. Verify unchanged bones and mesh motion across every clip.

## 0.91.0 - 2026-12-15

- Choose a new parent for a joint in Rig. The picker filters invalid branches and shows the current parent.

## 0.90.0 - 2026-12-15

- Reparent a joint in a local rig job. Rebase rest transforms and animation keys, verify the new parent in Blender and reject pose drift.

## 0.89.0 - 2026-12-15

- Edit one bone in Rig with local draft jobs. Place a new bone with axes or coordinates, rename a joint or remove an unused leaf. Rig and Sources describe the verified change.

## 0.88.0 - 2026-12-15

- Offline rig jobs can add one unweighted bone or remove an unused leaf. The Hope smoke test checks both edits across seven clips.

## 0.87.0 - 2026-12-15

- Compare original, weighted and spring playback at the same run frames across the loop cut in the Hope smoke test.

## 0.86.0 - 2026-12-15

- Carry spring history with the tie across loop cuts and ease abrupt joint changes in studio and web playback. Capture the continuous run transition and check joint steps alongside mesh clearance.

## 0.85.0 - 2026-12-15

- Reduce free ponytail flex to 0.14 radians per joint before contact. Report local joint steps separately at loop boundaries and capture the run bend in sequence.

## 0.84.0 - 2026-12-15

- Document manual spring setup in Godot. Preview a trusted weighted rig as a Unity scene copy with a data-only CharacterSpring component. Keep drafts out of the Unity catalog.

## 0.83.0 - 2026-12-15

- Load saved spring drafts with the web loader and play embedded clips with the studio solver. Scope collider lookups to the loaded character.

## 0.82.0 - 2026-12-15

- Build offline weighted rig drafts with pinned spring metadata in all three profiles. New weighted drafts lift the skinned mesh out of a static identity wrapper before Blender checks the clips.

## 0.81.0 - 2026-12-15

- Save spring settings as an immutable child of a weighted chain draft. Reopen the last reviewed rig in this browser and inspect spring lineage in Sources.

## 0.80.0 - 2026-12-15

- Strand transfer blends from pinned edges across the selected surface and normalizes the four strongest weights. The Hope preview check now measures head crossings and limits upper edge stretch.

## 0.79.0 - 2026-12-15

- Spring preview fits head, shoulders and back spheres on compatible head chains. Saved settings include bone-local spheres and strand thickness. The disposable Hope probe now checks sweater crossings over two continuous loops and measures upper strand stretch.

## 0.78.0 - 2026-12-15

- The disposable chain smoke test now captures side views and optionally measures strand seam separation and sweater intersections during walk and run. Hope's curl intersects the sweater even with springs off.

## 0.77.0 - 2026-12-15

- Weighted chain drafts can preview fixed-step spring motion, compare with mixer playback and save neutral settings JSON. Collision handling and game export are pending.

## 0.76.0 - 2026-12-15

- Chain transfer preserves weights along cuts and UV seams. The fit reports pinned vertices. The disposable Hope test follows the curl up to the tie.

## 0.75.0 - 2026-12-15

- Fit a bone chain on a saved selection in Rig. Adjust the rest points with axes or XYZ fields. Hosts can opt in to local Blender drafts with optional weight transfer. Review the verified draft at the same camera angle with its own joint report, heatmap, budget and Sources.

## 0.74.0 - 2026-12-15

- Chain drafts can transfer selected vertices to adjacent strand bones with normalized falloff. The host checks every changed weight and joint index.

## 0.73.0 - 2026-12-15

- Fit a three-to-five-bone chain to a saved strand selection in an offline Blender draft. Optional rest points adjust joint positions and directions. The original weights and clips stay intact.

## 0.72.0 - 2026-12-15

- Added offline rig rename drafts with immutable lineage and Blender comparisons across every clip.

## 0.71.0 - 2026-12-15

- Added per-joint weight maps and framing in Rig, including during clip playback.

## 0.70.0 - 2026-12-15

- Added equip, unequip and named hand loadouts to the flagged web preview. Switching to rowing releases the lantern and reserves the hand.

## 0.69.0 - 2026-12-15

- Added offline hand exports for all three GLB profiles with a bone-local socket node, pinned loadouts, item budgets and CC0 credits. Publication remains tint-only.

## 0.68.0 - 2026-12-15

- Added immutable hand loadouts, local CC0 lantern registration and an exclusive rowing state with a two-handed warning.

## 0.67.0 - 2026-12-15

- Added a local hand socket gizmo, numeric controls, snapping and immutable socket drafts. The harness patch adds TransformControls to the pinned viewer inventory.

## 0.66.0 - 2026-12-15

- Added a draft-only Sketchfab MCP action and fake-provider tests for owner grants, quarantine, provenance and attribution. Live imports remain disabled.

## 0.65.0 - 2026-12-15

- Browse public Sketchfab metadata from the library, item preview or MCP. Open a hosted preview on demand. Imports remain disabled.

## 0.64.0 - 2026-12-15

- Compare a verified top rebake with its source at the saved pose and across the motion sheet. Inspect both cuffs in five stress poses on Hope.

## 0.63.0 - 2026-12-15

- Extend-region requests can send a reviewed selection to a local top tint job, keep detached label versions and show job and draft IDs in history. Repair publishing stays disabled.

## 0.62.0 - 2026-12-15

- Added a synchronized open split preview in Parts, a 12-frame contact sheet, rowing arm poses and a five-pose check for merged semantic splits.

## 0.61.0 - 2026-12-15

- Added read-only cuff and jumper checks on current request cards, including raw skin influences, shared indices, colour candidates and active mask coverage.

## 0.60.0 - 2026-12-15

- Added fix proposals, append-only notes, stale detection, saved pose replay and linked request tools.

## 0.59.0 - 2026-12-15

- Parts saves immutable selections with the source, topology, label map, precise triangle and vertex IDs, bind-pose anchors, camera, pose and a PNG preview.

## 0.58.0 - 2026-12-15

- Added durable internal split jobs with atomic model and mask registration, recovery checks and a separate copy of the original browser suggestion on first save.

## 0.57.0 - 2026-12-15

- Added an internal open-cut Blender worker for saved element maps, clip sampling, lossless merge verification, boundary diagnostics and per-element tint masks. Explicit geometry edits remain disabled.

## 0.56.0 - 2026-12-15

- Added the Parts pane, confidence and label overlays, visible surface selection, undo and redo, and revision-pinned label draft routes. Includes a disposable browser check for Hope.

## 0.55.0 - 2026-12-15

- Added internal biped part suggestions, seam-aware colour flood, agreement metrics and label-derived tint masks. The optional local atlas check uses the isolated Blender decoder.

## 0.54.0 - 2026-12-15

- Added topo-1 geometry hashes, immutable face labels with draft undo and redo, and exact face and vertex resolution in Blender. The optional Hope check tests coincident geometry and rejects ambiguous mappings.

## 0.53.0 - 2026-12-15

- Added the first P3a regression test for a no-edit Hope split and merge in headless Blender. It checks face identity, skinning, all seven clips and five rendered poses.

## 0.52.0 - 2026-12-15

- Completed P2b validation for Web, Godot 4 and Unity. Added a repeatable external Khronos check for the six exported GLBs. See INTEGRATION.md for the fixture warning baseline.

## 0.51.0 - 2026-12-15

- Compare export checks for workspace GLBs and baked drafts in the Export tab. Show the checked digest and distinguish temporary viewer changes from saved colours.

## 0.50.0 - 2026-12-15

- Add optional offline FBX conversion using isolated headless Blender and a Unity catalog import option with companion checksums.

## 0.49.0 - 2026-12-15

- Add the Unity character catalog and editor importer with GLB digest checks, menu and batch entry points.

## 0.48.0 - 2026-12-15

- Ship the Godot 4 scene import script with manifest lookup, GLB digest verification and revision and clip metadata.

## 0.47.0 - 2026-12-15

- Add Godot 4 and Unity GLB exports with the same neutral manifest and approval checks as web. Unity preview warns above four skin influences. Engine importers are pending.

## 0.46.0 - 2026-12-15

- Add a browser consumer for uncompressed web exports and an optional, isolated comparison of the game's legacy and manifest loads.

## 0.45.0 - 2026-12-15

- Exercise a real headless Blender tint through disposable linked publishing. Check the painted pixels, registered digest, manifest and installed bytes. Live publishing stays disabled.

## 0.44.0 - 2026-12-15

- Test link replacement and renewal while the disposable host reads a publish request. Verify denial before card creation or grant redemption. Live publishing stays disabled.

## 0.43.0 - 2026-12-15

- Bind disposable publish cards and in-flight exports to one link registration. Cover renewal before redemption and immediate same-ID replacement during export. Live publishing stays disabled.

## 0.42.0 - 2026-12-15

- Pin the approval service before confirmation. Reject a service change before redeeming an owner grant. Exercise replacement and link removal during disposable export.

## 0.41.0 - 2026-12-15

- Disposable publishing now requires synchronous ownerCurrent checks after redemption, after export and before manifest replacement. Added linked revocation coverage and a host restart checklist. Production publishing stays disabled.

## 0.40.0 - 2026-12-15

- Tested the Windows staging watchdog at the exact limits and just beyond each one, with directory junctions and with a Blender worker exiting immediately after an oversized write.

## 0.39.0 - 2026-12-15

- Added a Windows staging watchdog for offline tint bakes. Disposable Blender probes cover excess bytes and file counts. Polling allows transient overshoot.

## 0.38.0 - 2026-12-15

- Added read-only offline publish inspection with digest checks, missing bindings and staging file identification. Tested after both simulated writer crashes.

## 0.37.0 - 2026-12-15

- Added a linked publish smoke across separate disposable host processes. Checked registry reconstruction, conflicting records, stale cards and owner grants, and fresh publication.

## 0.36.0 - 2026-12-15

- Require a separate one-use owner grant for disposable publishing. Tested denial with shared page credentials alone, a mismatched plan and an expired grant. Production publishing remains disabled.

## 0.35.0 - 2026-12-15

- Restarted the disposable publish host across two checkouts in the linked smoke test. Verified stale links and decisions fail before a fresh approval publishes once.

## 0.34.0 - 2026-12-15

- Added a disposable linked publish smoke test with harness confirmation cards, approval service restart and concurrent retries. Live publishing remains disabled.

## 0.33.0 - 2026-12-15

- A newly approved publish can recover the temporary hard link left by a crash during GLB installation. Added process interruption and conflicting link tests. Live publishing remains disabled.

## 0.32.0 - 2026-12-15

- Added disposable POST publish and linked char_publish bindings with shared owner confirmation. Tested expiry, refusal, replay and a dropped HTTP response. The stock patch keeps publishing disabled.

## 0.31.0 - 2026-12-15

- Added an internal writer for approved tint exports. Install immutable GLBs before switching the manifest. Tested contention, interruption, stale manifests and rollback in disposable projects. Live publishing remains disabled.

## 0.30.0 - 2026-12-15

- Added a neutral tint manifest and in-memory uncompressed web export. Validate the previous manifest and preserve the exact reviewed GLB. No destination writes.

## 0.29.0 - 2026-12-15

- Added the internal owner confirmation gate for reviewed tint drafts. Publication remains disabled.

## 0.28.0 - 2026-12-15

- Added local bake, cancellation and verified draft review controls. Sources shows the bake inputs and output alongside the parent history.

## 0.27.0 - 2026-12-15

- Added actor-scoped draft review, verified GLB retrieval and retryable art registry integration. The original outfit remains available for review after a new tint is saved.

## 0.26.0 - 2026-12-15

- Added a host-only Windows job switch with reviewed input pins, per-link actor resolution and graceful shutdown. Added a disposable HTTP and linked MCP smoke test. Jobs remain off by default.

## 0.25.0 - 2026-12-15

- Added opt-in HTTP and MCP local tint job handlers with shared startup recovery, actor-scoped status and cancellation. The default harness patch supplies no job owner.

## 0.24.0 - 2026-12-15

- The Windows runner now requires the private jobs path. Interrupted launchers leave a recoverable profile identity there. Added a disposable Windows test for live worker protection, launcher termination, memory limits and launch failure.

## 0.23.0 - 2026-12-15

- Trusted offline tint jobs now register immutable drafts after checking the inputs again. Recovery verifies committed drafts and removes interrupted staging files. Live dispatch and publishing remain disabled.

## 0.22.0 - 2026-12-15

- Added durable offline tint job IDs, cancellation, single-host ownership, generation checks and recovery after forced exit. The smoke test now runs the bake through the job runner. Outputs remain in memory.

## 0.21.0 - 2026-12-15

- Added a Windows x64 AppContainer and job object to the offline Blender check. The worker verifies its token, resource limits and synthetic canaries before image decoding. Added cancellation and busy checks.
- Requested frequent canvas readback for the tint preview and Chrome comparison to avoid observed one-level channel differences.

## 0.20.0 - 2026-12-15

- Added a disposable headless Blender tint bake with pinned inputs, lossless PNG replacement and a Chrome comparison. Runtime jobs and publishing remain disabled.

## 0.19.0 - 2026-12-14

- Select a reviewed, content-addressed jumper mask while retaining the original pair. Drafts bound to a different mask become stale. Added rollback and corruption tests.

## 0.18.0 - 2026-12-14

- The disposable browser draft test now compares every decoded atlas channel against the local mask and expected swatch, including alpha and Original.

## 0.17.0 - 2026-12-14

- Added an optional independent comparison of development lineage with original files and Tripo ledger entries in the browser smoke suite.

## 0.16.0 - 2026-12-14

- Added a studio-only hand socket and a CC0 lantern with its Blender source. Browser coverage checks the grip against the saved transform at five poses in every development clip and exercises disposal during character switches.

## 0.15.0 - 2026-12-14

- Added Save draft in Overview, restored compatible jumper colours on reload and flagged stale masks. Preserved the host checkout picker and generation checks. Added browser tests in a temporary checkout.

## 0.14.0 - 2026-12-14

- Added immutable jumper outfits, stale draft detection and guarded saves via POST draft and char_draft. The viewer controls still preview only.

## 0.13.0 - 2026-12-14

- Added authenticated UV-bound jumper masks and reversible, preview-only colour swatches.

## 0.12.0 - 2026-12-14

- Added the Rig pane, joint tree, humanoid suggestions and read-only char_validate.
- Decode paired weight and joint sets before preview. Reject missing pairs and invalid formats.

## 0.11.0 - 2026-12-14

- Added seven lighting presets, a 1.60 m scale figure, animated skeleton and wireframe controls.
- Added provisional tier comparisons and GLB inspection for draws, materials, texture dimensions and peak skin influences.

## 0.10.0 - 2026-12-14

- Added authenticated read-only Settings for the project engine and export path. The harness patch resolves configured destinations and the active web prototype default.

## 0.9.0 - 2026-12-14

Added derived library cards, filters, authenticated character details and read-only char_list and char_show tools.

## 0.8.0 - 2026-12-14

Added the read-only Sources pane, verified local image previews, task and registry evidence, gap and stale indicators, and browser checks for both backfilled chains.

## 0.7.0 - 2026-12-14

Added authenticated lineage reads and char_lineage with stored source checks, downstream stale marks and registry evidence. Sources UI pending.

## 0.6.0 - 2026-12-14

Added offline source preservation and lineage validation, plus the export profile interface. The studio UI is unchanged.

## 0.5.0 - 2026-12-14

Added the CC0 fox fixture, source metadata, oblique framing for long models and browser checks for model disposal and context restoration.

## 0.4.0 - 2026-12-14

Added looping clip playback, pause, speed selection, time readout, scrubbing and return to rest pose.

## 0.3.0 - 2026-12-14

Added bounded GLB inspection, authenticated revision tickets, lazy three.js rest-pose previews, measured height and a missing-runtime fallback.

## 0.2.0 · 2026-12-14

Added project library reads, legacy revision checks, reference portraits, search and selection by URL.

## 0.1.0 · 2026-12-14

Added the tab after Sprites, query-preserving shell, empty library, read-only host adapter, pinned reversible patch, isolated smoke check and standalone release archive.
