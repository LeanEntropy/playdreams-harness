# public/assets

Static binary assets (spritesheets, atlases, audio, fonts) go here. Vite serves
this folder from the site root, so a file at `public/assets/hero.png` loads as
`/assets/hero.png`:

```ts
this.load.image("hero", "/assets/hero.png");
```

The template ships with **zero** binary assets — every texture is generated
procedurally at boot (`src/render/textures.ts`). Add real art here as the
prototype takes shape, and record its licence/provenance alongside it.
