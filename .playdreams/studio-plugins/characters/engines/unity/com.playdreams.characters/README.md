# PlayDreams Characters for Unity

Unity 6000.0 or newer, with glTFast 6.22.0 and Newtonsoft JSON 3.2.2. `characters-engine.mjs install`
copies this folder to `<unityProject>/Packages/com.playdreams.characters` as an embedded package. Put
the export folder (it holds `manifest.json`) under `Assets/`, select `manifest.json` and run
**Assets > PlayDreams > Import Character Manifest**. Batch: `-executeMethod
PlayDreams.Characters.Editor.CharacterImporter.ImportBatch -characterManifest Assets/.../manifest.json`.

## What the importer sets

Every manifest (schemaVersion 1 or 2) fills one `CharacterCatalog.Entry` per character in
`PlayDreamsCharacters.asset`: `id`, `revision`, `outfitRevision`, `sha256`, `clips` and `prefab`. When
the GLB carries them, it also sets `eyeAtlas` and `headOffset`. For a GLB with an eye atlas it also
turns on glTFast's **Textures Readable** import setting and reimports it, because `CharacterEyeAtlas`
paints the lids into the albedo on the CPU.

A schemaVersion 2 manifest can also set these fields. Each one stays empty when the entry lacks it:

| Entry field | Manifest field | Type |
|---|---|---|
| `sockets` | `sockets` | `Socket[]`: `name`, `bone`, `position`, `rotation` (glTF axes) |
| `loadouts` | `loadouts` | `Loadout[]`: `name`, `mode`, `items` of `{socket, item, itemRev, prefab}` |
| `defaultLoadout` | `defaultLoadout` | string |
| `springs` | `springs` | `Spring[]`: `chain`, `stiffness`, `damping`, `gravity`, `radius`, `colliders` |
| `faceClips` | `faceClips` | `FaceClip[]`: `name`, `dur`, `path`, `sha256` |
| `extensions` | `extensions` | `ExtensionValues[]`: `id`, `valuesJson` |
| `eyeAtlasFile` / `headOffsetRef` | `eyeAtlas` / `headOffset` | `{path, sha256}` / `{take, joint}` |

A carried item gets its `prefab` only when `manifest.json` `items[item].rev` equals the loadout's
`itemRev`, the path is `items/<id>.<sha256>.glb` and the file's digest matches. A v1 manifest imports
the same way it always has.

## Sockets and loadouts

```csharp
var loadout = character.AddComponent<CharacterLoadout>();
loadout.basis = CharacterHeadOffset.Basis.MirrorX;   // glTFast; MirrorZ for the FBX import
loadout.Changed += name => Debug.Log(name);
loadout.Setup(character.transform, entry);           // entry: a CharacterCatalog.Entry
loadout.Apply("Lantern walk");
```

`Setup` adds one `Socket_<socket>` child under each socket's bone. Each one gets an `Offset` child at
the socket's bone-local `pos` and `quat`, converted to Unity axes. `Apply` puts each carried item's
prefab under that socket's `Offset`. `free` and `reserved` loadouts place nothing. `reserved` means
the game owns both hands. `Current` names the applied loadout. `defaultLoadout` applies at `Setup`.

If a carried item has no resolved prefab, or the loadout is unknown, `Apply` returns `false` and the
current items stay. `Setup` returns `false` and adds nothing for a missing bone, a bad socket name, a
duplicate socket or an invalid loadout. Destroying the component removes its socket objects.

## Springs

```csharp
var spring = character.AddComponent<CharacterSpring>();
spring.chains = Array.ConvertAll(entry.springs,
    s => CharacterSpring.FromManifest(character.transform, s, CharacterHeadOffset.Basis.MirrorX));
spring.Bind();             // after the rest pose is in place
// autoStep (default on) steps in LateUpdate with Time.deltaTime. Off: call spring.Step(dt) yourself
// after the Animator has written the pose. Call spring.Cut() on a clip cut.
```

`CharacterSpring` is a port of the studio solver (`client/spring.js`). It runs fixed 1/120 s
substeps with the same parameters and the same integration order, so a Unity chain follows the
studio preview. `TipOffset(chain)` is the end tip minus its rest tip, in world metres. `Restore()` (and
disabling the component) puts the rest pose back. `Bind` returns `false` for a missing bone or a chain
that is not one parent line.

Each joint's local +Y must run along its segment, as the studio's draft writer exports it.
`FromManifest` measures each joint's length in the bound pose: a joint reaches the next chain bone,
and the last joint reaches its first child, or repeats the previous length.

## Game look settings

Settings that were saved in the studio for the game's own effects arrive in `entry.extensions`. An
effect implements `ICharacterExtension` on a component of the character's prefab. The game applies the
values when it spawns the character, and again whenever they change:

```csharp
foreach (var effect in character.GetComponentsInChildren<ICharacterExtension>()) {
    string json = entry.ValuesJson(effect.ExtensionId);   // null: nothing was published
    if (json != null) effect.Apply(json, 0f);
}
```

After every publish, run **Import Character Manifest** again. A prefab that uses an earlier model keeps
it until you change it.

### Pictures in the studio

With the editor open, the studio can show the character's own prefab: `CharacterPreview` places a copy in
a temporary preview scene, calls `Apply`, samples the clip and draws one picture. It saves nothing. The
copy lives in Edit mode, so `Awake` and `Start` do not run before `Apply`.

`Apply` may change the objects of the character it is on, and use a `MaterialPropertyBlock`. It must not
change `sharedMaterial`, assets, static state or the open scene, because closing the preview does not undo
that. When an asset or an open scene did change, the studio shows no picture and names what changed.

## Unit mapping

The manifest uses metres, glTF axes and Y up. glTFast mirrors X on import; the FBX import mirrors Z.
`CharacterCatalog.ToUnity(value, basis)` converts:

| Manifest | Unity | Mapping (MirrorX) |
|---|---|---|
| `sockets[s].pos` (m, bone-local) | `Socket_<s>/Offset.localPosition` | `(-x, y, z)` |
| `sockets[s].quat` `[x, y, z, w]` (bone-local) | `Socket_<s>/Offset.localRotation` | `(x, -y, -z, w)` |
| `springs[i].chain` | `Settings.joints` | 1:1 |
| `springs[i].radius` (m) | `Settings.strandRadius` | 1:1 |
| `springs[i].colliders[c].offset` (m, bone-local) | `Sphere.offset` | `(-x, y, z)` |
| `springs[i].colliders[c].radius` (m) | `Sphere.radius` | 1:1 |
| `springs[i].gravity` (m/s², vector) | `Settings.gravityVector` | `(-x, y, z)` |
| `springs[i].stiffness` | `Settings.stiffness` | 1:1 (same solver) |
| `springs[i].damping` | `Settings.damping` | 1:1 (same solver) |

MirrorZ uses `(x, y, -z)` and `(-x, -y, z, w)`.

## Tests

`Tests/EditMode` and `Tests/PlayMode` run with the Unity Test Framework. Add
`"testables": ["com.playdreams.characters"]` to the project's `Packages/manifest.json` to list them.
`SpringReferenceTests` steps the fox tail from `SpringReference.json` (the studio solver's own
output) and checks every tip offset within that file's `toleranceM`.
