// Which files a JS module's source names. Used by the tests that copy only the modules a program needs.
const STATIC_RES = [
  /(?:^|[\s;}])(?:import|export)\s[^;]*?\sfrom\s*["']([^"'\n]+)["']/g,
  /(?:^|[\s;}])import\s*["']([^"'\n]+)["']/g,
];
const DYNAMIC_RE = /\bimport\(\s*["']([^"'\n]+)["']\s*\)/g;
const URL_RE = /new URL\(\s*["']([^"'\n]+)["']\s*,\s*import\.meta\.url\s*\)/g;
const LIT_RE = /["'`]((?:\.{1,2}\/)?[\w@./-]+\.(?:mjs|js|json|html|css|svg|png|py))["'`]/g;
const REPO_RE = /["'`](\.playdreams\/[\w@./-]+\.[a-z]+)["'`]/g;

/**
 * Every reference a JS module's source makes: `imports` (static: must resolve), `lazy` (literal
 * dynamic imports: followed when allowed, dropped otherwise), `files` (literals relative to the
 * module's dir) and `repo` (repo-relative `.playdreams/...` literals).
 */
export function jsRefs(src) {
  const imports = [];
  for (const re of STATIC_RES) for (const m of src.matchAll(re)) imports.push(m[1]);
  const lazy = [...src.matchAll(DYNAMIC_RE)].map((m) => m[1]);
  const files = [...src.matchAll(URL_RE)].map((m) => m[1]);
  for (const m of src.matchAll(LIT_RE)) files.push(m[1]);
  const repo = [...src.matchAll(REPO_RE)].map((m) => m[1]);
  return { imports, lazy, files, repo };
}
