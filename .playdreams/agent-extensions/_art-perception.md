# Extraction with Nano Banana 3 (perception)

Nano Banana 3 can paint a map of an existing image instead of a new picture: a mask, a surface
normal map or a depth map. The harness decodes that map back onto the source's own pixels, so
every output matches the source exactly in size and position.

## When to offer it

- **Cutout:** only when the free flat-key cleanup fails its QA (`jen-remove-bg` / `jen-asset-qa`:
  the key colour is inside the subject, or the edges are busy). Offer it to the artist with the
  price; never run it unasked. Imported art and screenshots qualify the same way.
- **Pick one object among many:** a box or a point on it.
- **Normals:** lit 2D sprites and backgrounds (no other normal-map source exists in the harness).
- **Depth:** 2.5D parallax, depth fog, depth-sorted layer splits.

There is no studio button yet. Use `art-gen.mjs` or the `art_extract` tool.

## Commands

```
art-gen.mjs generate --perceive mask    --from-image i-012 --target "the goblin" --out art/goblin.png
art-gen.mjs generate --perceive mask    --source art/scene.png --box gem=120,80,90,60 --point 500,350
art-gen.mjs generate --perceive normals --source art/rock.png --out art/rock.png
art-gen.mjs generate --perceive depth   --source art/bg.png --steer glass-see-through
art-gen.mjs quote    <same flags>                  (spends nothing)
art-gen.mjs perceive-decode --map i-NNN            (free: finish or redo decoding a stored map)
```

Boxes are `x,y,w,h` and points `x,y`, in the source's pixels. A mask takes a target text OR
boxes/points, never both. Steering (`--steer`, one per call): depth `glass-see-through`,
`glass-first-surface`, `painting-flat`, `painting-3d-scene`; normals `mirror-first-surface`,
`mirror-reflection`, `remove-occluder`, `photo-depicted-3d`, `photo-physical-print`.

## Cost

Defaults: masks 1K / medium thinking (about $0.054), normals and depth 2K / high (about $0.11).
Every quote also states `worstCaseUsd` (about $0.52 at 1K, $0.53 at 2K). That figure is derived
from the model's 65,536-token output limit; Google enforces no spend cap on thinking. The ledger
records the billed cost from the response.

## Outputs

The raw map is stored as a studio image and never goes to `--out`.

| Mode | `--out` gets | Also stored |
|-|-|-|
| mask, text | the cutout (source pixels, alpha = mask) | `.mask.png` |
| mask, boxes/points | the union cutout | `.mask-<label>.png`, `.cutout-<label>.png` |
| normals | `normal.png` (alpha = source alpha) | `.normal-valid.png` |
| depth | `depth16.png` (16-bit) | `.depth.json`, `.depth-valid.png`, `.depth-preview.png` |

Each run also writes `.perception.json` (the manifest: source, map, transform, outputs, checks,
cost). Without `--out` everything stays in the store under `perception/<map id>/`. 8-bit outputs
appear on the Images page as derived images (lineage: output → map → source).

**Checks.** An empty mask, a box IoU below 0.5, a point outside its own mask, normals usable on
less than 90% of the opaque pixels, or depth valid on less than half the image mark the item
`partial` with the reason. A partial item is still billed; read the reasons before retrying.

## Engines

- **Normals** are OpenGL Y+, camera space. Godot: `CanvasTexture.normal_texture` on a `Sprite2D`
  with a `PointLight2D`. Unity URP 2D: Sprite Editor → Secondary Textures `_NormalMap`, Texture
  Type Normal map. three.js: `MeshStandardMaterial.normalMap`, `colorSpace = NoColorSpace`. Use
  them on 2D sprites and backgrounds only: camera-space normals are wrong on 3D mesh textures.
- **Depth:** white is near; codes are linear in inverse depth between `minM` and `maxM`
  (`depth.json`, encoding `inverse-linear-white-near-v1`); code 0 = no depth (sky or invalid).

## Avoid

- Re-running a paid call to fix decoding: use `perceive-decode --map` (free).
- Editing or moving the source to "fix" outputs: decoding reads the pinned copy, never the file.
- Steering text of your own: only the listed suffixes are sent; the templates are fixed.
