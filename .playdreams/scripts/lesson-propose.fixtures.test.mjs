// Shared fixtures for the lesson-proposal tests: the frozen clock, the source event every
// candidate cites, a projected temp project (with the one doc the default evidence cites), the
// telemetry reader, a stubbed command runner, and the `preview` step approve is bound to.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { recordPreview } from "./lesson-approve.mjs";
import { recordEvent } from "./lesson-events.mjs";
import { markAsDevRepo } from "./lib/dev-repo.fixtures.test.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { TELEMETRY_LOG } from "./paths.mjs";

export const NOW = () => "2026-09-03T12:00:00.000Z";
export const EVENT = "gate:B_gdd:pending>approved";

export function project() {
  const root = makeTempDir("pd-lesson-propose-");
  // `docs/GDD.md:42` is the default evidence; evidence is verified, so the file must exist.
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "docs", "GDD.md"), "# GDD\n");
  // The owner's deciding verbs run only in the harness dev repo (a game project never asks its
  // user about a lesson — lesson-verbs.mjs), so these fixtures carry the dev-repo marker.
  markAsDevRepo(root);
  recordEvent(root, { kind: "gate", name: "B_gdd", from: "pending", to: "approved" }, { now: NOW });
  return root;
}
export const telemetry = (root) =>
  existsSync(join(root, TELEMETRY_LOG))
    ? readFileSync(join(root, TELEMETRY_LOG), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
    : [];
export const okRun = (argv) => ({ ok: true, argv, output: "" });
export const base = (over = {}) => ({
  role: "civi",
  event: EVENT,
  lesson: "Three verbs, never four.",
  evidence: "docs/GDD.md:42",
  ...over,
});
/** The review step: `show` records the preview hash an approval must match. */
export const preview = (root, id) => recordPreview(root, id, { now: NOW });
