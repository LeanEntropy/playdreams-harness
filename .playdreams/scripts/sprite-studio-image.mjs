// Jen's headless surface for the image route. `--allow-unpriced-spend` deliberately has no
// equivalent here or in the page: a UI button that authorizes an unpriced spend is a cap
// with a bypass. The escape hatch stays on jen-generate-cli itself.
import "./lib/script-run.mjs";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { loadJenConfig } from "./jen-config.mjs";
import {
  DEFAULT_BACKEND,
  DEFAULT_MODEL,
  estimateBatchUsd,
  listBackends,
} from "./sprite-studio-backends.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { generateImage, readArtDirection, readImageJob } from "./sprite-studio-images.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";
import { EXIT } from "./verdict.mjs";

function flags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    out[key] = next && !next.startsWith("--") ? next : true;
    if (out[key] !== true) i++;
  }
  return out;
}

const need = (f, name) => {
  if (typeof f[name] !== "string") throw new StoreError("USAGE", `--${name} is required`);
  return f[name];
};

export async function runImageCli(argv, deps = {}) {
  const {
    repoRoot = process.cwd(),
    cfg = loadJenConfig(repoRoot),
    store: storeDeps = {},
    runCli,
    now,
    idempotencyKey = `sk_${randomUUID().replace(/-/g, "")}`,
    operationId = `op_${randomUUID().replace(/-/g, "")}`,
    runStartedAt = new Date(Date.now() - 86_400_000).toISOString(),
  } = deps;
  const root = storeRoot(repoRoot);
  const f = flags(argv);
  try {
    initStore(root, storeDeps);
    if (f["list-backends"]) return { ok: true, backends: listBackends(cfg), exitCode: EXIT.pass };
    const backend = f.backend ?? DEFAULT_BACKEND;
    const model = f.model ?? DEFAULT_MODEL;
    if (f.estimate)
      return {
        ok: true,
        exitCode: EXIT.pass,
        count: Number(f.count ?? 1),
        ...estimateBatchUsd({
          backend,
          model,
          size: f.size ?? "1024x1024",
          quality: f.quality ?? "high",
          count: Number(f.count ?? 1),
          cfg,
        }),
      };
    if (f.status)
      return { ok: true, exitCode: EXIT.pass, job: readImageJob(root, need(f, "image")) };

    // --from names a reference to condition the generation on, but the collection-model migration
    // (Task 40) has not landed on this path: generateImage consumes `fromImageId`, so the old
    // `fromRev` spelling would be silently ignored and a PAID generation would run UNCHAINED.
    // Fail closed — reject before any reservation — rather than drop a reference the caller paid for.
    if (f.from !== undefined)
      throw new StoreError(
        "USAGE",
        "reference-conditioned generation via --from is not yet supported on the collection model (Task 40); omit --from",
      );
    const characterId = need(f, "id");
    const prompt = need(f, "prompt");
    const enabled = listBackends(cfg).filter((b) => b.keyPresent);
    if (!enabled.some((b) => b.backend === backend))
      return {
        ok: false,
        code: "NO_BACKEND",
        exitCode: EXIT.absent,
        error: `no key for backend "${backend}"; set its env var in .env`,
      };
    const art = readArtDirection(repoRoot);
    // --id stays REQUIRED. --from is rejected fail-closed above until Task 40 wires it to
    // `fromImageId`; no reference is threaded here, so a paid generate never runs silently unchained.
    const out = await generateImage(
      root,
      {
        characterId,
        prompt,
        label: f.label === true ? "" : (f.label ?? ""),
        backend,
        model,
        size: f.size ?? "1024x1024",
        quality: f.quality ?? "high",
        background: f.background ?? "transparent",
        assetType: f.preset === true ? undefined : f.preset,
        seed: f.seed ? Number(f.seed) : null,
        count: Number(f.count ?? 1),
        artDirectionPath: art.path,
        artDirectionFingerprint: art.fingerprint,
        idempotencyKey,
        operationId,
        runStartedAt,
        cfg,
        now,
      },
      { runCli, repoRoot, now },
    );
    const failed = out.results.filter((r) => !r.ok).length;
    return { ok: failed === 0, exitCode: failed ? EXIT.fail : EXIT.pass, ...out };
  } catch (e) {
    if (e instanceof StoreError)
      return {
        ok: false,
        code: e.code,
        error: e.message,
        exitCode: e.code === "USAGE" ? EXIT.unverifiable : EXIT.fail,
      };
    throw e;
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const out = await runImageCli(process.argv.slice(2));
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.exitCode ?? (out.ok ? EXIT.pass : EXIT.fail));
}
