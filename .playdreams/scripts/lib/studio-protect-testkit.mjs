// Shared fixtures for the studio-plugins/ protection tests: a small real harness source that ships
// only the character studio folder, a project installed from it, and a start of that project's own
// studio in a child process. No test lives here; it ships beside the tests that import it.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { STOCK_HASHES_PATH } from "../install-into.mjs";
import { REPO_ROOT } from "../install-into-testkit.mjs";
import { spawnSync } from "./env-child.mjs";
import { hashManaged } from "./managed-hash.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

export const STUDIO = ".playdreams/studio-plugins/characters";
const MANIFEST = ".playdreams/template-manifest.json";
const SKIP = /(\.test\.mjs|[\\/](__fixtures__|__goldens__|node_modules|screens))$/;

export const put = (root, rel, data) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), data);
};
export const get = (root, rel) => readFileSync(join(root, rel));
export const text = (root, rel) => readFileSync(join(root, rel), "utf8");

export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Every file below `root/rel` -> { rel: sha256 of its raw bytes }. */
export function treeBytes(root, rel = "") {
  const out = {};
  if (!existsSync(join(root, rel))) return out;
  for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) Object.assign(out, treeBytes(root, child));
    else out[child] = digest(get(root, child));
  }
  return out;
}

/** The studio groups of the real manifest: the tests prove what ships, not a copy of it. */
export const studioGroups = () =>
  JSON.parse(text(REPO_ROOT, MANIFEST)).managed.groups.filter((g) =>
    String(g.lead).startsWith(`${STUDIO}/`),
  );

/**
 * A harness source shipping only the studio folder: this checkout's files with `edits`
 * ({ rel under the plugin: (text) => text }) applied, its stock hashes covering `previous` too.
 */
export function studioSource({ edits = {}, version = "1.0.0", previous = [] } = {}) {
  const root = makeTempDir("studio-src-");
  cpSync(join(REPO_ROOT, STUDIO), join(root, STUDIO), {
    recursive: true,
    filter: (src) => !SKIP.test(src),
  });
  for (const [rel, edit] of Object.entries(edits)) {
    const p = `${STUDIO}/${rel}`;
    put(root, p, edit(existsSync(join(root, p)) ? text(root, p) : ""));
  }
  const managed = {
    directories: [".playdreams/studio-plugins/"],
    files: [MANIFEST, STOCK_HASHES_PATH],
    groups: studioGroups(),
  };
  put(root, MANIFEST, JSON.stringify({ templateVersion: version, managed }));
  const hashes = {};
  for (const from of [...previous, root])
    for (const rel of Object.keys(treeBytes(from, STUDIO))) {
      hashes[rel] ??= [];
      hashes[rel].push(hashManaged(rel, get(from, rel)));
    }
  put(root, STOCK_HASHES_PATH, JSON.stringify(hashes));
  return root;
}

/** A project holding what the studio host needs beside the plugin folder, ready for install(). */
export function studioProject() {
  const root = makeTempDir("studio-proj-");
  for (const dir of ["scripts", "ui-schemas", "hooks/lib"])
    cpSync(join(REPO_ROOT, ".playdreams", dir), join(root, ".playdreams", dir), {
      recursive: true,
      filter: (src) => !SKIP.test(src),
    });
  return root;
}

// Starts the project's own studio host, opens the character page and its script.
const startSource = (kitUrl, appUrl, root) => `
const [kit, app] = await Promise.all([
  import(${JSON.stringify(kitUrl)}), import(${JSON.stringify(appUrl)}),
]);
const studio = await app.createStudioApp({
  root: ${JSON.stringify(root)}, generation: 1, hostLinkId: "lnk_h1", storeDeps: kit.ignoredStoreDeps,
});
const page = await fetch("http://127.0.0.1:" + studio.port + "/art-studio/characters");
const src = /["(]([^"(]*characters\\/main[.]js[^"]*)"/.exec(await page.text())?.[1];
const asset = await fetch("http://127.0.0.1:" + studio.port + src);
console.log("STARTED " + page.status + " " + asset.status);
await studio.close();
`;

/** -> { ok, out }: whether the installed studio starts and serves its character page. */
export function startStudio(root) {
  const url = (f) => pathToFileURL(join(root, ".playdreams/scripts/playdreams-mcp", f)).href;
  const r = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      startSource(url("studio-testkit.mjs"), url("studio-app.mjs"), root),
    ],
    { cwd: root, encoding: "utf8", env: spawnEnvForTests(), timeout: 60_000, windowsHide: true },
  );
  return { ok: /^STARTED 200 200$/m.test(r.stdout ?? ""), out: `${r.stdout}\n${r.stderr}` };
}
