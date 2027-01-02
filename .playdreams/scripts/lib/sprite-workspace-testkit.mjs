// Fixtures for the sprite workspace suites (plan 2026-11-20 S6-S8): a hand-built git worktree
// layout (main + linked A, no real git) with the studio store in main, a picker ctx whose edit
// targets resolve through the injected runGit, registered art in main (and copied into A), and one
// picker API call helper. A plain module, NOT a *.test.mjs.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { recordArt } from "../art-registry-record.mjs";
import { resolveWriteTarget } from "../art-write-root.mjs";
import { STORE_REL } from "../sprite-studio-paths.mjs";
import { initStore } from "../sprite-studio-store-core.mjs";
import { worktreeLayout } from "./art-write-testkit.mjs";
import { PORT, TOKEN, testApprovals } from "./sprite-studio-api-testkit.mjs";
import { callPicker } from "./sprite-studio-take-fixture.mjs";

export const HDR = "x-pd-edit-target";
export const NOW = () => "2026-11-20T10:00:00.000Z";

export function workspace(prefix = "w5s-ws-") {
  const L = worktreeLayout(prefix);
  const root = join(L.main, STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, { exec: () => ({ status: 0 }) });
  const ctx = {
    root,
    repoRoot: L.main,
    port: PORT,
    token: TOKEN,
    now: NOW,
    approvals: testApprovals(),
    writeRootOpts: { runGit: L.runGit },
  };
  const target = (dir) => resolveWriteTarget(L.main, { workdir: dir }, { runGit: L.runGit });
  const write = (dir, rel, bytes) => {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), bytes);
  };
  /** Writes `rel` in main (and in A when `alsoA`) and registers main's copy; → its art id. */
  const put = (rel, bytes, { alsoA = true, record = true } = {}) => {
    write(L.main, rel, bytes);
    if (alsoA) write(L.a, rel, bytes);
    if (!record) return null;
    return recordArt(L.main, { files: [join(L.main, rel)], origin: "hand-authored" }).artId;
  };
  const api = (method, path, body, headers) => callPicker(ctx, method, path, body, headers);
  return { L, ctx, target, put, write, api, idA: target(L.a).checkoutId };
}
