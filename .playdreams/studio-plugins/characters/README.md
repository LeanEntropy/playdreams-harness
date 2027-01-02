# 3D Character Studio

For a GLB with a body animation and a separate morph-weight clip, open **Animation**. Choose the body clip under the viewer, expand **Compare, crossfade & additive**, select the weight clip as B and click **Play B as face over A**. Both start at zero. The body sets the loop length and a shorter face clip holds its last key. Stop preview to restore the original playback.

Open **Face** to inspect a head from the front, three-quarter view or profile. Entering Face stops playback at rest. Choose Both, Left or Right for paired Simple controls. Negative values on Frown / smile lower the corners. Mixed indicates different sides or opposing weights. Texture uses studio lighting, Clean shows unlit albedo and Shape highlights the last edited morph region on the wireframe. In game is unavailable. Drag the available ARKit sliders to preview a combination or choose Zero sliders. Leaving Face restores the original weights and camera. An expression you moved by hand returns with its sliders when you open Face again. Save it before you change characters.

The 3D Character Studio is a stock Art Studio tab in PlayDreams, after Sprites. This is version 0.170.0.

### Viewer and playback

It opens validated local revisions in an orbitable viewer. The height is measured at rest. Select a clip to loop it, adjust playback from 0.1× to 2×, or scrub to pause at a pose. Playback defaults to the embedded animation.

Front, 3/4, Left, Right and Back on the stage follow the way the character faces. Left is its own left side. Spin turns the camera until you drag. Reset returns to the opening view. Click the stage, then use Space to play and the arrow keys to step one frame at 30 fps.

The Animation tab lists every clip with its length. Click a clip to play it and click it again to pause. The previous and next buttons, the clip menu and the list always agree.

After you review a draft, **Workspace** and **Draft** appear above the tabs. Switching keeps the camera, clip, time, speed and Loop, so you can compare one frame before and after an edit. The studio keeps one draft until you open another character.

Opening another character, version or tab asks first when it would drop unsaved edits, and names them. Keep editing stays where you are. Reloading or closing the browser tab does not ask.

### Spring preview

On a weighted chain draft, turn on Spring preview in Rig and play or scrub a clip. Switch it off to compare the same pose. Save settings JSON keeps a local copy. Compatible head chains use approximate body spheres. Save spring revision stores an unpublished child of the weighted rig. If you reload while Blender checks an edit, return to Rig in the same tab and choose Review recovered rig draft when it finishes. Reopen rig draft restores the last reviewed job in this browser and loads its latest saved settings. Sources shows both revisions. All three export profiles can build offline rig drafts with saved spring settings or standalone weight edits. The optional web player uses the same spring solver as the studio. See the [Godot spring mapping](INTEGRATION.md#godot-spring-mapping) and [Unity draft preview](INTEGRATION.md#unity-rig-draft-preview) for engine integration.

### Check deformation

Check the tie for stretching and the body for intersections. Try the [animated CC0 fox](fixtures/README.md).

### Test pose

Open Rig → Test pose to rotate mapped joints from rest. On humanoids, try T, A, Crouch, Reach up, Sit or Extreme twist to inspect clothing and joint deformation. Each preset starts from rest and appears when the required joints are mapped. Drag the rings or use the XYZ sliders. Switch joints to combine rotations. Stress loop cycles from rest through the available presets. If there are no presets, rotate one or more joints first to loop your manual pose from rest. Check stretch pauses the loop. Use Next edge to inspect up to twelve highlighted edges and their bone weights. Stop loop freezes the current pose for inspection. Reset pose stops the loop and restores rest. Closing the panel, saving a map, leaving Rig or selecting a clip discards the preview.

### Game skeleton

For bipeds, Rig → Game skeleton shows the proposed 52 deform bones and two hand sockets. The removal list matches Tripo-style names and marks directly weighted joints. The target also needs new chains, including shared fingers. This preview leaves the model and clips unchanged.

### Compare clips

In Animation, expand Compare, crossfade & additive. Pick A in the transport and B in the panel. Compare A and B shows both clips at the same cycle position. Uncheck Match cycle position for independent loop lengths. Repeat alternates clips with a 0.16 s default fade. Preview layer adds B relative to its chosen 30 fps frame. Scrub or adjust weight while paused. Stop preview restores A and its original playback position.

### Animation events

On a workspace clip, choose a marker or enter sfx:step, then Add at playhead. Drag its slider to retime it. Click its time to seek. Save events before leaving the character.

### Random frame sheet

Random frame ×12 opens a photo check with the current camera and lighting. Shuffle to see new clip times and transitions. Each fade uses the panel duration and warp setting. Its percentage shows elapsed fade time. The sheet excludes procedural layers and viewer overlays.

**Save image** downloads what the stage shows as a PNG, named after the character, version and clip. Overlays you switched on are in it, editing handles are not. It works in the Studio view, uploads nothing and does not register art.

Resize the viewer by dragging its right edge, bottom edge or corner, or focus a handle and use the arrow keys. The toolbar offers S, M, L, Fit and reset, and the size is remembered in this browser. Compare the model under studio grey and six built-in times of day. Toggle the 1.60 m reference figure, skeleton and wireframe during playback. Set a budget class and tier below the preview. Green fits, amber needs the next tier, red exceeds both the selected tier and the next available tier. Grey has no proposed limit.

In Overview, save a named hand loadout on a character with a seeded socket. Choose the CC0 lantern, leave the hands free or reserve both hands for the game. Saving a lantern loadout adds the fixture and its licence to the project. Select a saved name and digest to restore it. Save or reset any socket edits first. A new socket revision starts a fresh list. These drafts cover hand state only. The development web preview can equip the exported lantern and switch hand loadouts. Finger poses, two-handed animation in the viewer and publication of hand drafts remain pending.

Open Rig to inspect the joint hierarchy, check vertex weights and edit the 22 humanoid slots or the [quadruped map](INTEGRATION.md#quadruped-map). Select Unmatched to release a joint before assigning it elsewhere. Check intentional helpers under joints without direct weights, then choose **Save rig map**. The map and warning preferences apply to this exact workspace model. Offline rig drafts include saved humanoid assignments and preserve unmatched slots. Draft previews are read-only. Choose a joint under Weight heatmap and use Frame influence to centre the camera on its weighted vertices. Orbit and scrub a clip to inspect the deformation. Select Original materials to clear the colours. Expand the warning to see joints without direct weights. A parent can still move its weighted descendants.

Save a selection in Parts, then open **Rig → Edit bones and weights**. **Paint weights** blends every interior vertex towards the target bone by the strength you enter. At 100% the target gets full influence. **Smooth weights** averages neighbours once. **Normalise weights** rescales the weights to total 100%. For these last two operations the review bone controls only the heatmap. Shared edges stay fixed. Use **Frame influence** before creating a draft to compare the result at the same angle. Play the clips to check the deformation.

On a masked character, expand **Edit bones and weights** in Rig. Select **Add one bone** and choose a parent and unique name. **Place bone** starts at the parent joint. Adjust the root and tip with the axes or XYZ fields. **Rename bone** changes the joint name. Check external references before using the result. **Reparent bone** moves a joint and its children. Choose the existing bone, then a new parent with similar motion. After creating the draft, select the moved joint in Weight heatmap to confirm its parent and influence. **Adjust rest pose** works on joints with a joint parent. For branches, the job adjusts child transforms and animation keys to preserve the sampled poses. Select **Show endpoints**, then choose Head or Tail. Drag the axes or type XYZ in metres. Head sets the pivot. Tail aims the joint and starts 8 cm along its local +Y axis. After creating a draft, the gold arrow follows the new orientation during playback. Toggle it off to inspect the mesh. **Remove unused leaf** requires a childless joint with no animation or skin references. Each edit creates a separate draft from the original.

For **Add a bone chain**, save a strand selection in Parts first. Choose a parent under **Attach to** and the nearest existing joint to the strand root under **Fit from**. Choose three to five bones and a unique prefix. **Fit strand** returns to rest pose and shades the selection. Select a rest point and drag its axes or enter XYZ in metres. Moving a shared point changes both adjoining bone directions. Refitting discards manual adjustments. Closing the editor or switching clips clears the fit.

With rig jobs enabled, check **Transfer selected weights** to blend interior weights into the new chain. The blend starts at the pinned edge and reaches full strength after 32% of the chain length along the surface. The pinned count includes shared edges and matching positions across UV seams. Leave it clear to add bones without changing weights. **Create draft ($0)** runs local Blender and opens the checked GLB. Inspect the new bones in the heatmap, play the clips and open Sources for the edit record. **Back to parent** leaves the unpublished draft on disk. Save any other pending edits before switching revisions.

Open Export to compare GLB checks across engines. It starts with the detected engine. Switch profiles to review the same file without changing the game project. Workspace checks exclude temporary tints and items. Open a baked draft to check its saved colour.

### Game look

This tab appears when the project has a studio extension for its engine. Each extension lists its own settings. Save keeps them for this character, and Use defaults fills in the extension's own values until you save. An extension that cannot be used shows its reason. From the project, `node .playdreams/scripts/studio-extension.mjs new <name>` makes one from [extension-template](extension-template/), and `check <id> --live` draws it.

In a three.js game, choose **Game look** on the stage to run the game's own effect file on the character, live. It keeps the clip, time and camera, and follows each setting as you change it. **Studio** goes back. A badge on the stage always says which of the two drew the picture, which settings are not shown, and whether the picture may differ in the game because the game uses another three.js version. Its tooltip names both versions. Game look uses the studio's grey light and leaves out springs, items, tints, test poses and overlays. Opening Face, Parts or Rig, starting a comparison, or opening another character or version returns to Studio. No effect starts by itself, also after a reload. If an effect fails, the stage returns to Studio and the **Game look** tab shows the reason. An effect's own checks appear as advice in Export.

In a Unity game, choose **Refresh** on the stage. The open Unity editor draws one still picture of the game's own prefab with the settings, clip, time and camera you see. Nothing is drawn until you click. The badge names the time and the published version, or says **older model** or **model not identified**. After a change to a setting the picture dims and says **Out of date**. After a change to the clip, time, camera or stage size, the studio's own model takes its place until the next **Refresh**. **Studio** goes back, and **Unity** shows the last picture again. If no picture can be drawn, the stage returns to Studio and the **Game look** tab shows the reason. The character must be published once and the editor must be open. See the [Unity package](engines/unity/com.playdreams.characters/README.md#pictures-in-the-studio) for what the game's component may do.

In a Godot game on Windows (Godot 4.6 or later), choose **Refresh** on the stage. A hidden Godot draws the game's own scene with the settings, clip, time and camera you see. It cannot change your game, and it closes when you leave the tab or after 5 minutes without a picture. The game's code still runs, so it can read your other files and use the network. If files are new or changed, choose **Import in Godot** first. That is the one step that writes to your game. `GODOT_BIN` must be the full path of Godot on a local drive. See the [Godot addon](engines/godot/addons/playdreams_characters/README.md#pictures-in-the-studio) for what the scene needs.

Export lists the settings a publish will write, and the approval card shows the same list. If a value changes in between, the page shows the new list and asks you to click again. If Godot may still show the earlier character, the page names the file to **Reimport**. After a publish to Unity, select the manifest and choose **Assets > PlayDreams > Import Character Manifest**. The studio only tells you: it never edits a scene or prefab that already uses the character.

**Only install extensions you trust.** An extension from someone else is code you add to your game, so read it first. The effect runs in a closed frame. It cannot read your studio session, save, spend, approve or publish, and it cannot send requests to the internet. One gap is known: in Chrome, an effect can open an empty connection to a server it names (`preconnect`). No request is sent, but the server's name can carry a little of the data the effect was given. This is untested in Firefox and WebKit. A very heavy shader can also slow or stop the browser's graphics.

A project with an extension closes the page to all outside frames, so **Open on Sketchfab** then uses a new tab. If you add the first extension while the page is open, reload it before you start Game look.

Open Settings in the tab header to check the game project engine and project-relative export path. Reopen it to refresh the values. Publish to game in Export writes the reviewed draft into the game after your approval. See the [opt-in web game preview](INTEGRATION.md#opt-in-web-game-preview) for the development flag and isolated comparison.

Search the library or expand Filters to narrow by role, kind, stage, design approval and detected issues. The check mark indicates design approval only. Card dates show the latest recorded source activity and dollar amounts estimate Tripo tasks.

On a trusted host with local jobs enabled, save a jumper tint and choose Bake saved tint. You can cancel while Blender runs. Review draft opens the verified GLB and adds the bake to Sources. Back to outfit restores editing. Reloading the same tab brings back the last job for that character during this host session.

Open Sources to inspect each recorded step, compare file hashes with link confidence, and expand task settings or generation prompts. The chain total covers unique Tripo tasks only.

The [Unity package](INTEGRATION.md#unity-character-catalog) builds a character catalog from the manifest and glTFast prefabs or optional [FBX companions](INTEGRATION.md#offline-fbx-option).

The Godot 4 [post-import script](engines/godot/addons/playdreams_characters/character_import.gd) checks the active GLB against the manifest and records the revision on the scene. See [installation and verification](INTEGRATION.md#godot-4-post-import).

The tab ships with the harness. No install step is needed. From this package run `node --test tests/`. See [Integration](INTEGRATION.md) for the engine runtime, publishing and the engine proofs.

![Empty library](screens/library.png)
![Dark theme after deep-link reload](screens/reload.png)

### Jumper preview

In Overview, choose a swatch from the art direction palette on a masked model. Original restores the decoded atlas. Choose Save draft to keep the colour across reloads and character switches. Unsaved previews are discarded. A changed mask leaves the original visible until you review the coverage and select a swatch. If a save is unconfirmed, reload to check the current draft. The [linked tool](mcp/README.md) can also save outfits.

### Hand socket editor

Open **Edit hand socket** in Overview to pause the clip and show the lantern. Choose Move to drag the local axes. Choose Rotate for the rotation gizmo: red, green and blue axis rings, a white view ring and a trackball. Press R to rotate freely, then X, Y or Z to lock an axis. A second press uses the local axis. Hold Ctrl for 5 degree steps and Shift for fine moves. Type a number for an exact angle. Enter or a click commits. Esc or right-click cancels. Snap uses 1 cm or 5 degree steps. Numeric fields use metres and XYZ degrees relative to the parent bone. Reset returns to the latest saved position and rotation. Save socket creates a studio draft. Only the seeded hand is editable in this version.


On a character with a compatible hand socket, check Harbour lantern in Overview. Play or scrub a clip to see the rigid grip follow the hand. Hover over the licence to inspect the source and digest. Switching characters clears the preview. The toggle does not change the outfit or the game. Finger poses stay as authored in each clip.

### Editing parts

Open Parts on a supported masked biped. Inspect the suggested colours or switch to Confidence. Percentages show the average model score margin for each suggested part. Review low scores first. Choose a part to select all its faces or use Click, Flood, Brush or Lasso. Hold Shift to add. Brush and Lasso return to rest pose. Select through includes back-facing triangle centres inside the lasso.

Pick the destination part and press Assign. Undo and Redo stay available until the revision closes. Save labels writes an immutable draft for the current checkout. Changing characters with unsaved edits asks first. Save before reloading. The draft does not change the active tint mask, model or game export.

### Save a region for review

In Parts, save the current labels, then choose an element or select faces in the viewer. Click **Save selection** to keep the highlighted view, pose and exact region with this revision. Saving labels does not approve them. The request history and repair controls are still in development.

In Parts, save labels and a selection, then open **Request a fix**. Choose a saved selection, describe the problem and file it. Use **Show me** to replay the highlighted pose. A change to the revision or saved labels makes the old selection stale. Filing a request records a proposal. For a missing sweater patch, select only faces that belong to the sweater, choose **Extend region** and **Blender**, then **Diagnose ($0)**. With a saved outfit colour and local jobs enabled, **Rebake top draft ($0)** adds the entire saved selection to top and rebuilds the mask from all top faces. Check the job and draft IDs in history. On a completed attempt, choose **Compare draft** for the saved camera and pose, then scroll through the paired frames. The original is on the left. Close to return to the parent. The attempt leaves the active labels, outfit and game alone.

On an open Detach / split, Re-weight or Extend region card, choose **Diagnose ($0)** to check the saved top and hands against the active jumper mask. The report recomputes on demand. Colour matches need visual review. No repair runs.

Choose **Compare open split** after saving at least two labels. The current view appears first, followed by paired source and split images. Click a pair to expand it. The preview pauses playback and uses the original atlas. It creates no revision.

On a biped with named arm and finger bones, scroll below either comparison sheet for both wrists in synthetic fist and reach poses. Check the cuff edges closely. Matching pictures alone cannot prove the pieces overlap.

### Workspace portraits

Overview shows **Render portrait** with local jobs enabled for a reviewed character with a jumper mask. The card renders the workspace rest pose without preview changes and remembers its last job in the current tab. The image stays in local job storage. It does not replace the library thumbnail or create a revision.

### Add a nod

In Rig, check the humanoid Head assignment and click Save rig map. Open Edit bones and weights, choose Retarget Nod-v1 (CC0) and create the draft. The one-second gesture uses the rest pose. Review the new clip in Animation. The draft keeps all original clips and records the motion licence.

In Animation, select a body clip without morph tracks for A. Choose a second clip B containing morph weights, rotation of a single recognized Head bone, or both. Play B as face over A adds the local head turn relative to B’s first frame and keeps the morph values absolute. B holds its last pose until A loops. Stop preview restores A.

### Face expressions

Open Face on a saved model. Try a preset or adjust the available sliders. A preset uses only supported shapes. Tilt, nod and turn rotate a detected Head joint relative to rest. Choose your camera angle before using Save expression. Enter a unique name and optional comma-separated tags. Save new adds a thumbnail. Click a thumbnail to load it, then use Update selected to rename, tag or revise it.

Open Face timeline and choose a body clip or rest pose. Move the scrubber, dial in a pose or pick a saved expression, then use Set key. Repeat at other times. Click a timestamp to replace or delete its key. Choose a duration from 1 to 10 seconds. Remove later keys or cues before shortening a clip. Play loops the selected duration with eased transitions and holds the first and last poses outside the keyed range. Choose a supported viseme and use Set viseme to mark its peak. Speech fades to silence within 120 ms on either side. Close peaks crossfade. On heads with eyeBlink shapes, Set blink marks full closure with 150 ms on each side. Auto-blink replaces the blink track with seeded peaks every 2 to 6 seconds, so some four-second takes have none. Select a blendshape to graph its combined weight. Sliders stay on the base pose. Enter a new name and choose Save clip. Load clip replaces the face tracks, rewinds to zero and keeps the current body layer. Without keys, saving pins the current sliders at zero seconds.

With two saved expressions, choose A and B and drag Mix. Blend interpolates between them. Add keeps A and adds a fraction of B. Use Save new to keep the result. Leaving Face restores the original pose. The library belongs to this exact model and stays outside the game.

### Record a face take

On a saved model with ARKit shapes, choose a duration under **Face timeline**, open **Webcam** and select **Record take**. The first use fetches the local tracking files. Allow video in the browser when prompted. The mirrored preview shows the camera feed. Tracking loss resets scores to neutral. Close Webcam or leave Face to cancel. A successful take replaces recorded scores and keeps speech and blink cues. Scrub to review, then use **Save clip** to keep it. Only facial scores and timing go into the recording. No audio or video is stored.
