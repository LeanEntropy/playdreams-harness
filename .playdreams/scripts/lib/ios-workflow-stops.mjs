// ios-workflow-stops — the lines in a project's own iOS workflow that stop a build over a finding. The
// workflow was copied in once and belongs to the project, so the harness never changes it: it says the edit.
import { findIosWorkflows } from "../ios-ci-detect.mjs";

const PREFLIGHT = /preflight-ios\.mjs/;
const SDK = /is below the required floor/;

/** The edits for one workflow's text, in order. [] when nothing in it stops a build. */
export function workflowEdits(text) {
  const lines = String(text).split(/\r?\n/);
  const edits = [];
  const code = (i) => !/^\s*#/.test(lines[i] ?? "");
  const pre = lines.findIndex((l, i) => PREFLIGHT.test(l) && code(i));
  const command = lines.slice(pre, pre + 5).join(" ");
  if (pre >= 0 && !/--before-build\b/.test(command))
    edits.push(`line ${pre + 1}: after "preflight-ios.mjs" add " --before-build"`);
  const sdk = lines.findIndex((l, i) => SDK.test(l) && code(i));
  const exit = lines.findIndex((l, i) => i > sdk && i <= sdk + 2 && /^\s*exit 1\s*$/.test(l));
  if (sdk >= 0 && exit >= 0) edits.push(`line ${exit + 1}: delete "exit 1"`);
  return edits;
}

/** What to tell the user, one block per workflow file. [] when there is nothing to say. */
export function workflowNotice(root, opts) {
  return findIosWorkflows(root, opts).flatMap(({ rel, text }) => {
    const edits = workflowEdits(text);
    if (!edits.length) return [];
    return [
      [
        `Your iOS workflow ${rel} still stops a build when a check finds something. Builds now go on with a`,
        "warning, and the check right before the upload refuses instead. The file is yours, so it was not",
        "changed. To get the new behavior, make this edit:",
        ...edits.map((e) => `  - ${e}`),
      ].join("\n"),
    ];
  });
}
