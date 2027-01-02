// Art registry chokepoint: the one in-process call every generator makes after it writes a file.
// Never spawns, never touches the network, never throws out of recordArt/relinkArt. Records are
// built from an explicit field whitelist (art-registry-record-build.mjs) — a request object is never
// spread into one, so an API key, auth header or env value has no path into a committed record.
import * as nodeFs from "node:fs";
import { dirname, resolve } from "node:path";
import { assertNoNestedCheckout } from "./art-gen-paths.mjs";
import { harvestOnRecord } from "./art-provenance-harvest.mjs";
import { appendEvent, loadIndex, registryPaths } from "./art-registry.mjs";
import {
  buildCreated,
  PARAM_KEYS,
  probeFile,
  relOrNull,
  str,
} from "./art-registry-record-build.mjs";

export {
  actorFromEnv,
  comfyWorkflowFacts,
  storeRefBlobs,
} from "./art-registry-record-build.mjs";

export const GENERATOR_CLIS = Object.freeze([
  "jen-generate-cli.mjs",
  "blender-sprites.mjs",
  "blender-prop.mjs",
  "jen-video-to-frames.mjs",
  "jen-fetch-web.mjs",
  "jen-remove-bg.mjs",
  "sprite-studio-export.mjs",
  "art-studio.mjs",
  "art-gen.mjs",
]);

/**
 * Where a library caller records: the explicit root, else the cwd. Under the test runner with no
 * explicit root it is null and recording is skipped — a test that wants a record passes a temp
 * root, so no suite ever writes into the real repo's registry (same rule as pipeline-event.mjs).
 */
export function recordRoot(explicit, { env = process.env, cwd = process.cwd() } = {}) {
  if (str(explicit)) return explicit;
  return env.NODE_TEST_CONTEXT || env.PLAYDREAMS_TEST_CHILD ? null : cwd;
}

/** generate()'s recordArt input. `req` is the resolved live request; `out` the runner's result.
 *  `defaultModel` is the openai fallback, passed in so this module never imports jen-config. */
export function generationRecord(req, { provider, prompt, out = {}, defaultModel = null }) {
  const model = provider === "openai" ? (req.model ?? defaultModel) : req.model;
  return {
    files: [out.imagePath ?? req.outPath],
    origin: "generated",
    generator: {
      tool: "jen-generate",
      provider,
      model: model ?? null,
      op: req.refs?.length ? "edit" : "generate",
      params: Object.fromEntries(PARAM_KEYS.map((k) => [k, req[k]])),
      requestId: out.requestId,
      ...(out.tokenSlot ? { tokenSlot: out.tokenSlot } : {}), // RunComfy slot NAME, never a value
    },
    // comfyui-local's body is the caller's workflow, not a prompt: sent is null, workflow is blobbed.
    prompt: {
      user: req.prompt,
      sent: req.backend === "comfyui-local" ? null : (out.sentPrompt ?? prompt),
    },
    refs: req.refs,
    workflow: req.workflow,
    label: req.label,
    assetKey: req.assetKey,
    character: req.character ?? null,
  };
}

// Tiered: registry journal -> fallback journal -> one stderr line. Every step swallows its own error.
function reportFailure(repoRoot, line, fsLike, stderr) {
  const text = `${JSON.stringify(line)}\n`;
  const paths = registryPaths(repoRoot);
  for (const target of [paths.failures, paths.fallbackFailures])
    try {
      fsLike.mkdirSync(dirname(target), { recursive: true });
      fsLike.appendFileSync(target, text);
      return;
    } catch {}
  try {
    stderr(`[art-registry] provenance NOT recorded (${line.code}): ${line.files.join(", ")}\n`);
  } catch {}
}

/**
 * Register one created record. Never throws: on failure `{ artId: null, error: code }`. A record
 * lives in the checkout that holds the file (plan 2026-11-18 §9.5): a file under a nested checkout
 * or repository of `repoRoot` is refused (PATH_OTHER_CHECKOUT), never recorded here. Recorded in a
 * linked checkout, the record is also appended to the home's harvest (art-provenance-harvest).
 */
export function recordArt(repoRoot, input = {}) {
  if (!repoRoot) return { artId: null }; // recordRoot said skip (test run with no explicit root)
  const inp = input && typeof input === "object" ? input : {};
  const fsLike = inp.fsLike ?? nodeFs;
  const stderr = typeof inp.stderr === "function" ? inp.stderr : (l) => process.stderr.write(l);
  const now = typeof inp.now === "function" ? inp.now : () => new Date();
  try {
    for (const f of Array.isArray(inp.files) ? inp.files : []) {
      const rel = relOrNull(repoRoot, f);
      if (rel) assertNoNestedCheckout(resolve(repoRoot), rel);
    }
    const ev = appendEvent(repoRoot, buildCreated(repoRoot, inp, fsLike), { now });
    harvestOnRecord(repoRoot, ev, { fsLike }); // a linked checkout: the home keeps a copy (§9.5.2)
    return { artId: ev.artId };
  } catch (e) {
    const code = String(e?.code ?? e?.name ?? "RECORD_FAILED");
    try {
      const files = (Array.isArray(inp.files) ? inp.files : []).map(
        (f) => relOrNull(repoRoot, f) ?? String(f),
      );
      const line = { at: new Date(now()).toISOString(), code, message: String(e?.message ?? e) };
      reportFailure(repoRoot, { ...line, files, tool: str(inp.generator?.tool) }, fsLike, stderr);
    } catch {}
    return { artId: null, error: code };
  }
}

/** Point an existing record at a moved/edited file: re-probe it and append `relinked`. Never throws. */
export function relinkArt(repoRoot, { artId, path } = {}, { fsLike = nodeFs, now } = {}) {
  try {
    if (!loadIndex(repoRoot).records.has(artId)) return false;
    const file = probeFile(repoRoot, path, fsLike); // { path, bytes, sha256, mediaType, kind, w, h }
    const ev = appendEvent(repoRoot, { type: "relinked", artId, file }, now ? { now } : {});
    harvestOnRecord(repoRoot, ev, { fsLike });
    return true;
  } catch {
    return false;
  }
}
