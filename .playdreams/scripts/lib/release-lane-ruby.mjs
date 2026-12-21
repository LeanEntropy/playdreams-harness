// The Ruby helpers every generated Fastfile carries (store-deploy.mjs init): each lane that changes
// the store wraps its push in `pd_with_release`, which asks `store-deploy.mjs lane-approval` for the
// person's typed approval of a manifest of exactly this run (lib/release-commands.mjs) BEFORE the push
// and reports the outcome after it — exit 0 landed, an exception unknown. It replaces the old
// `confirm:yes`, which any agent could pass. A GitHub Actions workflow_dispatch run whose job runs in
// the protected GitHub Environment is the person's own click (lib/release-gate.mjs ciDispatch, the
// same checks mirrored in Ruby), so the helper lets it through and says so.
// Kept in its own module so the Play and Apple Fastfiles share one copy.
import { PROTECTED_RELEASE_ENVIRONMENTS, RELEASE_ENVIRONMENT_VAR } from "./release-gate.mjs";

/** The helper block for `platform` ("play" | "apple"). Expects ROOT (the Fastfile's project root). */
export function releaseApprovalRuby(store) {
  return `# Release approval: the person types \`approve release <id>\` in the chat for the manifest
# store-deploy prints; a lane never runs on a flag an agent can pass.
def pd_release_cli(*args, **opts)
  sh("node", File.join(ROOT, ".playdreams/scripts/store-deploy.mjs"), *args, "--project", ROOT, log: false, **opts)
end

# The same checks as lib/release-gate.mjs ciDispatch: a workflow_dispatch run with a run id and an
# actor, whose job runs in the protected GitHub Environment. Anything less asks lane-approval, which
# refuses it (ci_unprotected) or wants the typed approval.
def pd_ci_dispatch?
  ENV["GITHUB_ACTIONS"] == "true" && ENV["GITHUB_EVENT_NAME"] == "workflow_dispatch" &&
    ENV["GITHUB_RUN_ID"].to_s.match?(/\\A\\d+\\z/) && !ENV["GITHUB_ACTOR"].to_s.strip.empty? &&
    ${JSON.stringify(PROTECTED_RELEASE_ENVIRONMENTS)}.include?(ENV["${RELEASE_ENVIRONMENT_VAR}"].to_s)
end

def pd_release_approval!(lane, extra)
  if pd_ci_dispatch?
    UI.important("#{lane}: approved by the workflow_dispatch run of #{ENV['GITHUB_ACTOR']} (run #{ENV['GITHUB_RUN_ID']}, environment #{ENV['${RELEASE_ENVIRONMENT_VAR}']})")
    return nil
  end
  failed = nil
  out = pd_release_cli("lane-approval", "--store", "${store}", "--lane", lane.to_s, *extra,
                       error_callback: ->(r) { failed = r.to_s })
  res = begin
    JSON.parse(failed || out.to_s)
  rescue StandardError
    {}
  end
  return res if failed.nil? && res["status"] == "approved"
  UI.user_error!("#{lane} needs the person's typed approval (#{res['status'] || 'refused'}): " \\
                 "#{res['detail'] || failed || out}. Next: #{res['next'] || 'run store-deploy.mjs lane-approval'}")
end

def pd_with_release(lane, extra = [])
  approval = pd_release_approval!(lane, extra.map(&:to_s))
  begin
    yield
  rescue Exception => e # rubocop:disable Lint/RescueException — the outcome is unknown either way
    pd_release_cli("lane-outcome", "--manifest", approval["manifestId"], "--key", approval["key"], "--exit", "1") if approval
    raise e
  end
  pd_release_cli("lane-outcome", "--manifest", approval["manifestId"], "--key", approval["key"], "--exit", "0") if approval
end
`;
}

/** `--flag value` pairs for the lane-approval call, skipping empty values (Ruby source). */
export const rubyArgs = (pairs) =>
  `[${pairs.map(([flag, expr]) => `*(${expr}.to_s.empty? ? [] : ["${flag}", ${expr}.to_s])`).join(", ")}]`;
