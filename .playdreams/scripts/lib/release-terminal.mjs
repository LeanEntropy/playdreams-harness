// `store-deploy.mjs approve --manifest <id>`: the person approves one upload in their own terminal. It
// writes the same approval as the phrase in the chat (lib/release-approval.mjs), so it is spent on one
// attempt of exactly that manifest: its file, store and track. On Codex it is the only way. An exception
// (lib/release-exception-approval.mjs) sends nothing: it lets a build out without the named checks.
import { approvalPhrase, approveCmd, approveInTerminal } from "./release-approval.mjs";
import { releaseGate } from "./release-gate.mjs";
import { manifestSummary, readManifest } from "./release-manifest.mjs";

/** → { result, code }, as every command of lib/release-commands.mjs. */
export async function approveCommand({
  args,
  releaseRoot,
  input = process.stdin,
  output = process.stdout,
  env = process.env,
}) {
  const id = args.manifest;
  const answer = (status, more, code = 1) => ({
    result: { cmd: "approve", status, manifestId: id, ...more },
    code,
  });
  const man = readManifest(releaseRoot, id);
  if (!man.ok) return answer("no_manifest", { detail: man.reason });
  const manifest = manifestSummary(man.manifest);
  const next = "run the same upload command again, or ask the agent to";
  // Without `env`: a GitHub run approves by itself and never comes here.
  const gate = releaseGate(releaseRoot, id);
  if (gate.ok) return answer("approved", { manifest, next }, 0);
  if (gate.status === "already_landed" || gate.status === "outcome_unknown")
    return answer(gate.status, { detail: gate.reason, next: gate.next });

  const { notHumanTerminal } = await import("../art-gen-consent.mjs");
  const why = notHumanTerminal({ env, stdin: input, stdout: output });
  if (why)
    return answer("own_terminal_required", {
      detail: `nothing was approved: ${why}`,
      next: `the person runs \`${approveCmd(id)}\` in a terminal they opened themselves, in the project folder`,
    });
  const { operation, track, requirements } = man.manifest.fields;
  const players =
    track === "production" ? " Your players then get a build that was not fully checked." : "";
  output.write(
    operation === "release-exception"
      ? `\nThis lets a build go to ${track} WITHOUT these checks, for 24 hours: ${requirements}.${players}\nThe upload itself is approved separately.\n${manifest}\n`
      : `\nThis approves ONE upload, within 24 hours:\n${manifest}\n`,
  );
  const said = await approveInTerminal(releaseRoot, man.manifest, { input, output, env });
  if (said === "approved") return answer("approved", { manifest, next }, 0);
  return answer("not_approved", {
    detail: `the line was not \`${approvalPhrase(id)}\`. Nothing was approved`,
  });
}
