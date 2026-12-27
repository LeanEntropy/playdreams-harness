import { mkdirSync, readFileSync, writeFileSync, realpathSync } from "node:fs";
import { readJson } from "./server/node-compat.mjs";
import { join, relative } from "node:path";
import { crc32 } from "node:zlib";
const manifest = readJson("plugin.json");

// Explicit inventory. New files, including local data, never ship by discovery.
export const files = [
  "server/extensions.mjs", "server/extension-stage.mjs", "server/extension-routes.mjs", "schemas/extension.json", "schemas/extension-versions.json",
  "extension-template/web/extension.json", "extension-template/web/effect.js", "extension-template/web/effect.d.ts",
  "extension-template/unity/extension.json", "extension-template/unity/CharacterEffect.cs",
  "fixtures/extensions/wet-coat.js", "tests/extension-fixtures.mjs", "tests/extensions.test.mjs",
  "client/extensions.js", "tests/extensions-client.test.mjs", "client/save-image.js", "tests/save-image.test.mjs", "client/look-stage.js", "tests/look-stage.test.mjs", "harness-patch/look-smoke-steps.mjs", "harness-patch/sketchfab-smoke-steps.mjs", "client/stage-bridge.js", "client/module-imports.js", "tests/module-imports.test.mjs", "client/stage-frame.js", "tests/stage-bridge.test.mjs", "harness-patch/extension-smoke.mjs", "harness-patch/layout-smoke.mjs", "harness-patch/layout-smoke-data.mjs", "harness-patch/layout-smoke-steps.mjs", "harness-patch/extension-attacks.mjs",
  "server/extension-preview.mjs", "mcp/extension-preview.mjs", "tests/extension-preview.test.mjs", "client/engine-view.js", "client/engine-import.js", "tests/engine-view.test.mjs",
  "server/extension-values.mjs", "schemas/extension-values.json", "tests/extension-values.test.mjs",
  "server/exporters/face.mjs", "schemas/eye-atlas.json", "schemas/head-offset.json",
  "client/webcam.js", "client/landmarker.js", "server/vision.mjs",
  "harness-patch/compare-head.mjs", "tests/head-split.mjs", "tests/blink-study.mjs", "client/face.js", "client/eye-atlas.js", "client/head-offset.js", "server/poses.mjs", "schemas/face-pose.json", "schemas/face-clip.json", "harness-patch/face-smoke.mjs",
  "schemas/rig-manifest.json", "server/exporters/rig.mjs", "tests/strand-probe.mjs",
  "client/spring.js", "schemas/spring.json", "schemas/spring-rev.json", "server/springs.mjs",
  "server/edit-rig.mjs", "blender/edit_rig.py", "schemas/rig-rev.json", "tests/strand-mask.mjs", "tests/rig-smoke.mjs",
  "schemas/loadout.json", "schemas/hand-manifest.json", "server/exporters/hands.mjs",
  "server/sketchfab-import.mjs", "mcp/sketchfab.mjs", "schemas/external-import.json",
  "client/skinned-box.js", "client/framing.js", "client/styles-narrow.js", "client/sketchfab.js", "server/sketchfab.mjs", "tests/sketchfab.test.mjs",
  "client/preview-split.js", "client/compare.js",
  "server/requests.mjs", "mcp/requests.mjs", "client/requests.js", "schemas/request-event.json",
  "schemas/split-rev.json", "server/split.mjs", "blender/split_parts.py", "tests/split.test.mjs", "tests/split-smoke.mjs",
  "tests/selection.test.mjs", "harness-patch/parts-smoke.mjs",
  "client/segment.js", "client/parts.js", "client/selection.js", "server/element-map.mjs",
  "server/segment.mjs", "server/parts-atlas.mjs", "tests/segment.test.mjs", "tests/segment-smoke.mjs",
  "tests/parts-parity.py", "tests/identity-smoke.mjs", "tests/identity-smoke.py",
  "server/png.mjs", "server/screenshot.mjs", "server/selections.mjs", "schemas/selection.json", "tests/selections.test.mjs", "tests/parity.test.mjs",
  "server/topology.mjs", "blender/face_identity.py", "tests/elements.test.mjs",
  "server/elements.mjs", "server/draft-files.mjs", "schemas/elements.json", "schemas/elements-draft.json",
  "engines/unity/com.playdreams.characters/package.json",
  "engines/unity/com.playdreams.characters/Editor/CharacterImporter.cs",
  "engines/unity/com.playdreams.characters/Editor/PlayDreams.Characters.Editor.asmdef",
  "engines/unity/com.playdreams.characters/Editor/PlayDreams.Characters.Editor.asmdef.meta",
  "engines/unity/com.playdreams.characters/Editor/CharacterImporter.cs.meta",
  "engines/unity/com.playdreams.characters/Editor/CharacterPreview.cs",
  "engines/unity/com.playdreams.characters/Editor/CharacterPreview.cs.meta",
  "engines/unity/com.playdreams.characters/Editor/CharacterPreviewModel.cs",
  "engines/unity/com.playdreams.characters/Editor/CharacterPreviewModel.cs.meta",
  "engines/unity/com.playdreams.characters/Editor/CharacterPreviewProject.cs",
  "engines/unity/com.playdreams.characters/Editor/CharacterPreviewProject.cs.meta",
  "engines/unity/com.playdreams.characters/Editor/CharacterPreviewWatch.cs",
  "engines/unity/com.playdreams.characters/Editor/CharacterPreviewWatch.cs.meta",
  "engines/unity/com.playdreams.characters/Tests/EditMode/CharacterPreviewTests.cs",
  "engines/unity/com.playdreams.characters/Tests/EditMode/CharacterPreviewTests.cs.meta",
  "engines/unity/com.playdreams.characters/Tests/PlayMode/PreviewProbe.cs",
  "engines/unity/com.playdreams.characters/Tests/PlayMode/PreviewProbe.cs.meta",
  "engines/unity/com.playdreams.characters/Runtime/ICharacterExtension.cs",
  "engines/unity/com.playdreams.characters/Runtime/ICharacterExtension.cs.meta",
  "engines/godot/addons/playdreams_characters/character_extensions.gd",
  "engines/unity/com.playdreams.characters/Runtime/CharacterHeadOffset.cs",
  "engines/unity/com.playdreams.characters/Runtime/CharacterHeadOffset.cs.meta",
  "engines/unity/com.playdreams.characters/Runtime/CharacterEyeAtlas.cs",
  "engines/unity/com.playdreams.characters/Runtime/CharacterEyeAtlas.cs.meta",
  "engines/unity/com.playdreams.characters/Runtime/CharacterSpring.cs",
  "engines/unity/com.playdreams.characters/Runtime/CharacterSpring.cs.meta",
  "engines/unity/com.playdreams.characters/Runtime/CharacterCatalog.cs",
  "engines/unity/com.playdreams.characters/Runtime/CharacterCatalog.cs.meta",
  "engines/unity/com.playdreams.characters/Runtime/PlayDreams.Characters.asmdef",
  "engines/unity/com.playdreams.characters/Runtime/CharacterLoadout.cs",
  "engines/unity/com.playdreams.characters/Runtime/CharacterLoadout.cs.meta",
  "engines/unity/com.playdreams.characters/README.md",
  "engines/unity/com.playdreams.characters/README.md.meta",
  "engines/unity/com.playdreams.characters/Tests/EditMode/PlayDreams.Characters.Tests.EditMode.asmdef",
  "engines/unity/com.playdreams.characters/Tests/EditMode/PlayDreams.Characters.Tests.EditMode.asmdef.meta",
  "engines/unity/com.playdreams.characters/Tests/EditMode/SpringReferenceTests.cs",
  "engines/unity/com.playdreams.characters/Tests/EditMode/SpringReferenceTests.cs.meta",
  "engines/unity/com.playdreams.characters/Tests/EditMode/CharacterLoadoutTests.cs",
  "engines/unity/com.playdreams.characters/Tests/EditMode/CharacterLoadoutTests.cs.meta",
  "engines/unity/com.playdreams.characters/Tests/EditMode/SpringReference.json",
  "engines/unity/com.playdreams.characters/Tests/EditMode/SpringReference.json.meta",
  "engines/unity/com.playdreams.characters/Tests/PlayMode/PlayDreams.Characters.Tests.PlayMode.asmdef",
  "engines/unity/com.playdreams.characters/Tests/PlayMode/PlayDreams.Characters.Tests.PlayMode.asmdef.meta",
  "engines/unity/com.playdreams.characters/Tests/PlayMode/CharacterRuntimeTests.cs",
  "engines/unity/com.playdreams.characters/Tests/PlayMode/CharacterRuntimeTests.cs.meta",
  "client/rotate-core.js", "client/rotate-gizmo.js", "tests/rotate-core.test.mjs", "tests/rotate-gizmo.test.mjs",
  "client/rotate-wiring.js", "tests/rotate-wiring.test.mjs",
  "tests/spring-reference.mjs",
  "tests/spring-reference.test.mjs",
  "fixtures/spring-reference.json",
  "engines/godot/addons/playdreams_characters/character_import.gd", "engines/godot/addons/playdreams_characters/eye_atlas.gd",
  "engines/godot/addons/playdreams_characters/head_offset.gd",
  "engines/godot/addons/playdreams_characters/character_loadout.gd", "engines/godot/addons/playdreams_characters/character_springs.gd",
  "engines/godot/addons/playdreams_characters/README.md",
  "server/exporters/glb.mjs", "server/exporters/godot4.mjs", "server/exporters/unity.mjs",
  "server/exporters/web-preview.mjs", "server/exporters/load-character.mjs", "server/exporters/web-rig.mjs", "harness-patch/compare-hope.mjs",
  "tests/publish-fixture.mjs",
  "server/manifest.mjs", "schemas/manifest.json", "server/exporters/web-three.mjs",
  "server/inspect-publish.mjs", "server/publish.mjs", "schemas/publish-request.json",
  "server/godot-imports.mjs", "tests/godot-imports.test.mjs", "tests/publish-values.test.mjs", "client/publish.js", "tests/publish-panel.test.mjs", "server/publish-extras.mjs", "tests/publish-extras.test.mjs",
  "client/jobs.js", "harness-patch/job-smoke.mjs", "harness-patch/chain-smoke.mjs",
  "mcp/face.mjs", "mcp/jobs.mjs", "tests/job-api.test.mjs",
  "server/registration.mjs", "schemas/tint-rev.json",
  "server/jobs.mjs", "schemas/job.json", "tests/jobs.test.mjs", "server/node-compat.mjs",
  "harness-patch/TintWorker.cs", "harness-patch/windows-runner.mjs", "blender/check_worker.py", "tests/worker.test.mjs", "tests/worker-smoke.mjs",
  "server/bake.mjs", "blender/render.py", "blender/bake_tint.py", "blender/export_fbx.py", "tests/fbx-smoke.mjs", "tests/bake-smoke.mjs",
  "server/items.mjs", "schemas/item.json", "fixtures/lantern.json", "fixtures/compat/outfit-v1.json", "fixtures/compat/loadout-carry-v1.json", "fixtures/compat/loadout-rowing-v1.json", "fixtures/compat/sockets-v1.json", "schemas/sockets.json", "schemas/socket-draft.json", "client/socket.js", "fixtures/lantern.glb", "blender/lantern.py", "tests/items.test.mjs",
  "mcp/draft.mjs", "server/outfit.mjs", "schemas/outfit.json", "schemas/outfit-draft.json", "tests/draft.test.mjs", "tests/builders.mjs",
  "server/regions.mjs", "schemas/regions.json", "client/tint.js", "tests/tint.test.mjs",
  "server/rig-map.mjs", "schemas/rig-map.json", "server/rig.mjs", "client/rig.js", "client/chain.js", "client/centreline.js", "tests/rig.test.mjs",
  "client/budget.js", "tests/budget.test.mjs",
  "mcp/library.mjs", "client/sources.js", "server/sources.mjs", "mcp/lineage.mjs", "tests/sources.test.mjs",
  "server/exporters/index.mjs", "tests/exporters.test.mjs", "tests/validate-exports.mjs",
  "server/schema.mjs", "server/lineage.mjs", "schemas/lineage.json", "tests/lineage.test.mjs", "tests/manifest.test.mjs",
  "fixtures/fox/character.json", "fixtures/fox/revs/r0-legacy/rev.json",
  "fixtures/fox/revs/r0-legacy/model.glb", "tests/fox.test.mjs",
  "client/events.js", "server/events.mjs", "schemas/clip-events.json", "client/animation.js", "client/playback.js", "tests/playback.test.mjs",
  ".gitattributes", ".gitignore", "plugin.json", "plugin.mjs", "pack.mjs",
  "README.md", "HANDOFF.md", "INTEGRATION.md", "CHANGELOG.md", "LICENSES.md",
  "screens/library.png", "screens/reload.png",
  "server/host-contract.mjs", "client/main.js", "client/styles.js", "client/clips.js", "client/versions.js", "client/views.js", "client/view-bar.js", "client/frame-loop.js", "tests/views.test.mjs", "client/transport.js", "tests/transport.test.mjs", "client/unsaved.js", "tests/unsaved.test.mjs", "tests/unsaved-panes.test.mjs", "tests/unsaved-face.test.mjs", "tests/three-stub.mjs", "client/preview-message.js", "tests/preview-message.test.mjs", "tests/dom.mjs", "tests/clips.test.mjs", "client/resize.js", "tests/resize.test.mjs", "client/viewer.js", "server/library.mjs", "server/inspect.mjs",
  "schemas/character.json", "schemas/rev.json", "tests/library.test.mjs", "mcp/README.md",
  "blender/README.md", "schemas/README.md", "fixtures/README.md",
  "tests/index.test.mjs",
  "harness-patch/smoke.mjs", "harness-patch/draft-smoke.mjs", "harness-patch/startup.mjs",
];

// ZIP32 stored entries, fixed DOS date 1980-01-01, no filesystem metadata.
export function archive() {
  const entries = [], directory = [];
  let offset = 0;
  for (const file of files) {
    const path = join(import.meta.dirname, file);
    if (relative(path, realpathSync.native(path))) throw new Error("Linked input " + file);
    const data = readFileSync(path);
    if (/\.glb$/i.test(file) && file !== "fixtures/lantern.glb" && file !== "fixtures/fox/revs/r0-legacy/model.glb") throw new Error("Unexpected model");
    const name = Buffer.from("characters/" + file);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    header.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    entries.push(header, name, data);
    offset += header.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...entries, ...directory, end]);
}
if (import.meta.main) {
  const dist = join(import.meta.dirname, "dist");
  mkdirSync(dist, { recursive:true });
  writeFileSync(join(dist, "3d-character-studio-" + manifest.version + ".zip"), archive());
}
