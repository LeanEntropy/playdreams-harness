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
// of silently drifting to another port. (The harness runners force their own
// port via CLI flags; these are the standalone-run defaults.)
export default defineConfig({
  server: { host: "127.0.0.1", port: 5182, strictPort: true, ...hmrOff },
  preview: { host: "127.0.0.1", port: 4182, strictPort: true },
  build: {
    target: "es2022",
    sourcemap: true,
    // three.js survives Vite 8's default (Oxc) minifier — verified via the
    // dist-mode web-smoke gate (see README "Gotchas"). Unlike Phaser 4, no
    // minify: false workaround is needed here.
    chunkSizeWarningLimit: 2000,
  },
});
