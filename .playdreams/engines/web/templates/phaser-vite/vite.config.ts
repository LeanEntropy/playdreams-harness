import { defineConfig } from "vite";

// HMR is a live-RELOAD channel. While the HARNESS owns the dev server (smoke /
// capture) it sets PLAYDREAMS_NO_HMR=1, because a parallel agent saving a source
// file mid-run destroys the page's execution context — which surfaces as a blank
// or wrong frame, not as a race. A human `npm run dev` never sets it, so
// interactive development keeps HMR. Required by the web template contract.
// Spread rather than `hmr: undefined` — the template tsconfig sets
// exactOptionalPropertyTypes, which rejects an explicit undefined.
const hmrOff = process.env.PLAYDREAMS_NO_HMR === "1" ? ({ hmr: false } as const) : {};

// The dev and preview servers bind to fixed ports so the Playwright config and
// the harness web runners can target a known URL. strictPort fails fast instead
// of silently drifting to another port.
export default defineConfig({
  server: { host: "127.0.0.1", port: 5180, strictPort: true, ...hmrOff },
  preview: { host: "127.0.0.1", port: 4180, strictPort: true },
  build: {
    target: "es2022",
    sourcemap: true,
    chunkSizeWarningLimit: 8000,
    // Phaser 4.2.0 renders a SILENT blank canvas when its bundle is minified —
    // both the Oxc minifier (Vite 8 / rolldown-vite default) and terser break
    // it independently (mangle AND compress each trigger it), with zero console
    // errors. Dev is unaffected, so this only bites the production build / the
    // turn-end gate. Shipping unminified is correct-over-small for a prototype
    // lane (staging serves gzip/brotli; the bundle is ~1.2 MB gzipped). Revisit
    // when a future Phaser 4.x survives minification. See README "Gotchas".
    minify: false,
  },
});
