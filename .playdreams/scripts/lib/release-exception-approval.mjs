// release-exception-approval — the user lets one build out although a check of it is missing. It uses the
// typed approval that an upload uses (lib/release-approval.mjs): the refusal shows the
// command for the user's own terminal (lib/release-terminal.mjs), and only what they type there counts. The id stands for this build, store,
// track and list of checks. The yes lasts 24 hours and is written into the build's record.
import nodeFs from "node:fs";
import { ledgerRootFor } from "../publish-ledger-root.mjs";
import { appendMerged } from "../release-verify-writer.mjs";
import { mainCheckoutRootFs } from "./env-worktree.mjs";
import { approvalPhrase, approveCmd, verifyToken } from "./release-approval.mjs";
import { buildManifest, writeManifest } from "./release-manifest.mjs";

// lib/release-upload.mjs releaseRootFor, which can't be imported here: it needs the module that needs this one.
const releaseRoot = (project) => {
  const root = ledgerRootFor(project);
  return mainCheckoutRootFs(root, nodeFs, () => {}) ?? root;
};

/** The checks to name, or null when an exception can't let this build out. `policy` refused it. */
function toExcept(policy, record, track) {
  // A Unity build may go out by exception on the internal track only (release-verify-gate.mjs).
  if (record.engine === "unity" && track !== "internal") return null;
  if (!policy.missing.every((m) => m.exceptionId)) return null;
  // What an earlier yes for this build and track covers stays covered.
  const before = policy.satisfied.filter((s) => s.via === "override").map((s) => s.id);
  const kept = (record.override?.requirements ?? []).filter((id) =>
    before.includes(id.replace(/:failed$/, "")),
  );
  return [...new Set([...policy.missing.map((m) => m.exceptionId), ...kept])];
}

/**
 * → { override } when the user has approved it, { ask } with the line to type, or null when no exception
 * can help. Never throws: without an answer the refusal stays.
 */
export function exceptionFor({ root, record, store, track, policy, now = () => new Date() }) {
  try {
    const requirements = toExcept(policy, record, track);
    if (!requirements) return null;
    const home = releaseRoot(root);
    const manifest = buildManifest(
      {
        store,
        app: record.packageName,
        track,
        operation: "release-exception",
        binarySha256: record.artifactHash,
        versionCode: record.versionCode,
        requirements: requirements.join(","),
      },
      { now: now() },
    );
    const yes = verifyToken(home, manifest.id, { now: now() });
    if (!yes.ok) {
      writeManifest(home, manifest);
      const risk =
        track === "production" ? " Your players then get a build that was not fully checked." : "";
      return {
        ask:
          `Only the user can let this build go to ${track} without ${requirements.join(", ")}.${risk} ` +
          `To do that, they run \`${approveCmd(manifest.id)}\` in their own terminal and confirm there ` +
          "(it counts for this build and track, for 24 hours). Then run the command again",
      };
    }
    const override = {
      artifactHash: record.artifactHash,
      versionCode: record.versionCode,
      store,
      track,
      requirements,
      approvedBy: yes.token.actor,
      reason: `typed in their own terminal: ${approvalPhrase(manifest.id)}`,
      expiresAt: yes.token.expiresAt,
      acknowledgedRisk: true,
    };
    appendMerged(record.artifactHash, { override }, { root, now });
    return { override };
  } catch {
    return null;
  }
}
