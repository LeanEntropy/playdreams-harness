import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyTree } from "./apply-tree.mjs";
import { persistConfig, readConfig, resolveGameRoot, setGameDir } from "./game-dir.mjs";
import { placementSettled } from "./game-dir-doctor.mjs";
import { ensureSeedAutoloads } from "./install-into.mjs";
import { alignTemplateClone } from "./lib/engine-mismatch.mjs";
import { activeEngineVersion } from "./lib/engine-version.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { fixLine } from "./lib/pd-key-reasons.mjs";
import { templatesToken } from "./lib/pd-key-resolve.mjs";
import { PD_TEMPLATES_ORIGIN, pdOriginOf } from "./lib/pd-origins.mjs";
import { projectTmpRoot } from "./lib/project-tmp.mjs";
import { fetchIndex } from "./match-template.mjs";
import { inHarnessRepo, SCOPE_STATE } from "./paths.mjs";
import { extractTarGz } from "./safe-extract.mjs";
import { loadState, saveState, stampTemplateScan } from "./scope-state.mjs";

// Builds ON a hosted code template: resolve it from the catalog, download the
// tarball, VERIFY sha256 (identity), SAFE-EXTRACT it (archive safety), apply it
// ENGINE-AWARE into the project, then stamp templateScan: matched. Tarballs are
// cached by <id>-<sha> so re-applies and repeated projects work offline.
// Usage: apply-template.mjs <template-id> [--dry-run] [--allow-unhashed]
// Only the user may opt into an entry with no catalog hash. A mismatch always fails.

const HERE = dirname(fileURLToPath(import.meta.url));
export const CACHE_DIR = join(HERE, "..", ".cache");

export const cachePath = (cacheDir, id, sha256) =>
  join(cacheDir, "templates", `${id}-${sha256 ?? "nosha"}.tar.gz`);

const sha256hex = (buf) => createHash("sha256").update(buf).digest("hex");

function offlineError({ id, sha256, cp, tarballUrl }) {
  return new Error(
    `Cannot apply "${id}" offline: no cached tarball. ` +
      `Expected sha256 ${sha256 ?? "(unknown)"}; checked cache ${cp ?? "(none)"}; ` +
      `retry online — download ${tarballUrl ?? "(no URL configured; set PLAYDREAMS_TEMPLATES_URL)"}.`,
  );
}

// Enforce the same catalog policy before reading the cache or downloading.
export async function acquireTarball({
  id,
  sha256,
  allowUnhashed = false,
  tarballUrl,
  token,
  cacheDir,
  doFetch = globalThis.fetch,
}) {
  const unhashed = sha256 == null || sha256 === "";
  if (unhashed && allowUnhashed !== true) {
    const err = new Error(
      `NO_SHA256: the catalog has no sha256 for "${id}". Only the user may accept unverified code with --allow-unhashed.`,
    );
    err.code = "NO_SHA256";
    throw err;
  }
  let url;
  if (tarballUrl) {
    try {
      url = new URL(tarballUrl);
    } catch {
      // Treat malformed URLs like other unusable catalog links.
    }
    if (url?.protocol !== "https:") {
      throw new Error(
        `Use an HTTPS tarball URL for "${id}". --allow-unhashed only permits a missing sha256.`,
      );
    }
  }
  if (unhashed) {
    console.warn(
      `WARNING: --allow-unhashed accepts "${id}" without a catalog sha256. Its contents cannot be verified.`,
    );
  }
  const cp = cacheDir ? cachePath(cacheDir, id, sha256) : null;
  if (cp && existsSync(cp)) {
    const cached = readFileSync(cp);
    if (unhashed || sha256hex(cached) === sha256) return new Uint8Array(cached);
  }
  if (!url) throw offlineError({ id, sha256, cp, tarballUrl });
  const trusted = pdOriginOf(url) === PD_TEMPLATES_ORIGIN;
  let res;
  try {
    res = await doFetch(url.href, {
      headers: trusted && token ? { authorization: `Bearer ${token}` } : {},
      redirect: "error",
    });
  } catch {
    throw offlineError({ id, sha256, cp, tarballUrl });
  }
  if (trusted && (res.status === 401 || res.status === 403))
    throw new Error(
      `download failed for "${id}": ${token ? "your PlayDreams key was refused" : "not signed in to PlayDreams"} (HTTP ${res.status}). ${fixLine(token ? "unknown" : "missing")}`,
    );
  if (!res.ok)
    throw new Error(`download failed for "${id}": HTTP ${res.status} from ${tarballUrl}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  const got = sha256hex(buf);
  if (!unhashed && got !== sha256) {
    throw new Error(
      `sha256 mismatch for "${id}": expected ${sha256}, got ${got} (refusing to apply)`,
    );
  }
  if (cp) {
    mkdirSync(dirname(cp), { recursive: true });
    writeFileSync(cp, buf);
  }
  return buf;
}

// Engine pins are advisory. Compare major.minor and suggest an upgrade only for newer templates.
export function versionPinAdvisory({ id, templateEngineVersion, projectEngineVersion }) {
  const mm = (v) => {
    const m = String(v ?? "").match(/^(\d+)\.(\d+)/);
    return m ? [Number(m[1]), Number(m[2])] : null;
  };
  const t = mm(templateEngineVersion);
  const p = mm(projectEngineVersion);
  if (!t || !p || (t[0] === p[0] && t[1] === p[1])) return null;
  if (t[0] < p[0] || (t[0] === p[0] && t[1] < p[1]))
    return `template "${id}" built on ${t.join(".")}, project on ${p.join(".")} — it applies; expect the deltas in coding-standards.md.`;
  return (
    `WARNING: template "${id}" is pinned to engine ${templateEngineVersion} but this project targets ${projectEngineVersion}. ` +
    `It will apply anyway (advisory, not a gate) — reconcile afterwards with $upgrade-engine, and expect API deltas ` +
    `(engines/godot/agent-extensions/coding-standards.md lists them).`
  );
}

export async function applyTemplate({
  id,
  destRoot,
  url = process.env.PLAYDREAMS_TEMPLATES_URL,
  token = templatesToken(),
  index,
  cacheDir = CACHE_DIR,
  dryRun = false,
  allowUnhashed = false,
  doFetch = globalThis.fetch,
  fetchIndexFn = fetchIndex,
  tmpRoot = projectTmpRoot(),
  projectEngineVersion = null,
}) {
  if (!index) ({ index } = await fetchIndexFn({ url, token, cacheDir, doFetch }));
  const t = (index.templates ?? []).find((x) => x.id === id);
  if (!t) {
    throw new Error(
      `unknown template "${id}" — not in the catalog. Find one: node .playdreams/scripts/match-template.mjs "<core mechanic>"`,
    );
  }
  const engine = t.engine ?? "godot";
  const tarballUrl =
    t.tarballUrl ?? (url ? `${url.replace(/\/$/, "")}/templates/${id}.tar.gz` : null);
  const buf = await acquireTarball({
    id,
    sha256: t.sha256,
    allowUnhashed,
    tarballUrl,
    token,
    cacheDir,
    doFetch,
  });

  const work = mkdtempSync(join(tmpRoot, `tmpl-extract-${id}-`));
  try {
    extractTarGz(buf, work);
    if (!existsSync(join(work, "template.json"))) {
      throw new Error(
        `template "${id}" tarball is missing template.json — refusing to apply a malformed template.`,
      );
    }
    // Pin source: the catalog entry, else the tarball's own template.json.
    let pinned = t.engineVersion;
    if (!pinned) {
      try {
        pinned = JSON.parse(readFileSync(join(work, "template.json"), "utf8")).engineVersion;
      } catch {
        /* no pin — advisory stays null */
      }
    }
    const advisory = versionPinAdvisory({
      id,
      templateEngineVersion: pinned,
      projectEngineVersion,
    });
    const { copied, skipped } = applyTree({ srcRoot: work, destRoot, engine, dryRun });
    return { id, engine, copied, skipped, advisory };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * placementSettled, except that the web track never requires /new-game: an unrecorded web project
 * gets its own folder named after the template, recorded on first use, instead of a refusal. A
 * misplaced game (or any other engine) still gets the refusal.
 */
export function webPlacementDefault(root, id, { log = () => {} } = {}) {
  const placement = placementSettled(root);
  const cfg = readConfig(root);
  if (placement.settled || cfg?.engine !== "web" || placement.verdict !== "unrecorded")
    return placement;
  persistConfig(root, setGameDir(cfg, id, { mode: "subdir" }));
  log(`Recorded the game directory: ${id}/ (web track default).`);
  return placementSettled(root);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  loadEnvOrExit(process.cwd());
  const id = process.argv[2];
  const dryRun = process.argv.includes("--dry-run");
  if (!id || id.startsWith("--")) {
    console.error(
      "usage: node .playdreams/scripts/apply-template.mjs <template-id> [--dry-run] [--allow-unhashed]",
    );
    console.error(
      '       find an id with: node .playdreams/scripts/match-template.mjs "<core mechanic>"',
    );
    process.exit(1);
  }
  // Guard: runs IN a game project, not the harness repo (harness-dev marks the clone).
  if (inHarnessRepo()) {
    console.error("apply-template runs inside a game project, not the harness repo. Aborting.");
    process.exit(1);
  }
  // Direct fs copies bypass the Write hook. Enforce placement before creating the engine root.
  const placement = webPlacementDefault(".", id, { log: console.log });
  if (!placement.settled) {
    console.error(
      `Refusing to clone: the game directory is not settled (${placement.verdict}).\n` +
        `  Record it first — node .playdreams/scripts/game-dir.mjs --set Game\n` +
        "  (or --set . --mode repo-root if this repo IS the game), then re-run.\n" +
        "  Inspect: node .playdreams/scripts/game-dir-doctor.mjs",
    );
    process.exit(1);
  }
  try {
    // Clone into the game/engine project dir (config.gameDir, default "." == repo
    // root) so the template's project.godot lands where the runners expect it.
    const destRoot = resolveGameRoot(".");
    // The project's pinned engine version (reconciled cache in config.json) —
    // feeds the version-pin advisory; absent config -> no advisory.
    let projectEngineVersion = null;
    try {
      projectEngineVersion = activeEngineVersion(
        JSON.parse(readFileSync(".playdreams/config.json", "utf8")),
      );
    } catch {
      /* no config — advisory off */
    }
    const { engine, copied, skipped, advisory } = await applyTemplate({
      id,
      destRoot,
      dryRun,
      allowUnhashed: process.argv.includes("--allow-unhashed"),
      projectEngineVersion,
    });
    if (advisory) console.error(`\n!!! ${advisory}\n`);
    const where = destRoot === "." ? "" : ` into ${destRoot}/`;
    console.log(
      `${dryRun ? "[dry-run] would copy" : "copied"} ${copied.length} file(s) from template "${id}" (${engine})${where}; skipped ${skipped.length} existing.`,
    );
    if (skipped.length)
      console.log(
        `  preserved (already present): ${skipped.slice(0, 8).join(", ")}${skipped.length > 8 ? " …" : ""}`,
      );
    if (!dryRun) {
      // The clone is where project.godot first appears, after install ran without one.
      if (engine === "godot" && copied.includes("project.godot"))
        alignTemplateClone({ root: ".", version: projectEngineVersion });
      for (const name of ensureSeedAutoloads({ root: ".", gameDir: destRoot }))
        console.log(`registered the ${name} autoload in project.godot`);
      const s = loadState();
      if (s) {
        saveState(stampTemplateScan(s, { status: "matched", templateId: id }));
        console.log(
          `Stamped templateScan: matched (${id}). New game-code writes are now unblocked.`,
        );
      } else if (engine !== "web") {
        // The web track keeps no ledger and has no template gate: nothing to stamp there.
        console.log(
          `No ${SCOPE_STATE} yet — run /new-game, then this stamp happens automatically.`,
        );
      }
      console.log(
        "Next: read the template's CLAUDE.md and EXTEND it (add scenes/methods/config); never rewrite working systems.",
      );
    }
    process.exit(0);
  } catch (err) {
    console.error(String(err?.message || err));
    process.exit(1);
  }
}
