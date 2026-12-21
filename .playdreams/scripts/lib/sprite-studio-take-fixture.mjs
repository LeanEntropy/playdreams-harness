// Test fixtures for the picker suites: a store inside a temp repo (git check stubbed) and a take
// imported from the deterministic fixture frames. A plain module, NOT a *.test.mjs.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { handlePickerApi } from "../sprite-studio-api-picker.mjs";
import { FIXTURE_NOW, writeFrameFolder } from "../sprite-studio-fixture.mjs";
import { importClip } from "../sprite-studio-import.mjs";
import { STORE_REL } from "../sprite-studio-paths.mjs";
import { initStore } from "../sprite-studio-store-core.mjs";
import { PORT, request, res, TOKEN, testApprovals } from "./sprite-studio-api-testkit.mjs";
import { makeTempDir, writeTestBudget } from "./test-tmp.mjs";

export const NOW = FIXTURE_NOW;
export const STORE_DEPS = { exec: () => ({ status: 0 }) };

export function makeRepo(prefix) {
  const repo = makeTempDir(prefix);
  writeTestBudget(repo);
  const root = join(repo, STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, STORE_DEPS);
  return { repo, root };
}

export function importFixtureTake(
  root,
  { characterId = "hero", actionId = "walk", count = 8, size = 32 } = {},
) {
  const frames = writeFrameFolder(makeTempDir("ss-frames-src-"), count, { size });
  return importClip(root, { characterId, actionId, frames, options: { fps: 24 }, now: NOW });
}

export const pickerCtx = (root, repo) => ({
  root,
  repoRoot: repo,
  port: PORT,
  token: TOKEN,
  now: NOW,
  approvals: testApprovals(),
});

/** One picker API call; `json` is the parsed body or null. */
export async function callPicker(ctx, method, path, body, headers) {
  const r = res();
  const owned = await handlePickerApi(
    request(method, `/api/art-studio/${path}`, body, headers),
    r,
    ctx,
  );
  return { owned, status: r.statusCode, json: r.body ? JSON.parse(r.body) : null };
}
