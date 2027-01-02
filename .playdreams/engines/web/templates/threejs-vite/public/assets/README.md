# public/assets

Static binary assets (glTF/GLB models, textures, HDRIs, audio) go here. Vite
serves this folder from the site root, so a file at `public/assets/hero.glb`
loads as `/assets/hero.glb`:

```ts
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
const gltf = await new GLTFLoader().loadAsync("/assets/hero.glb");
```

The template ships with **zero** binary assets — every mesh is procedural
geometry generated at boot (`src/render/scene.ts`: capsule, spheres, boxes,
icosahedron, a `GridHelper`). Add real art here as the prototype takes shape,
and record its licence/provenance alongside it.
