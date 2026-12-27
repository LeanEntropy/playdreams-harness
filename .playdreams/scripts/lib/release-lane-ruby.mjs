// The Ruby helpers every generated Fastfile carries (store-deploy.mjs init): each lane that changes
// the store wraps its push in `pd_with_release`, which asks `store-deploy.mjs lane-approval` for the
// person's typed approval of a manifest of exactly this run (lib/release-commands.mjs) BEFORE the push
// and reports the outcome after it — exit 0 landed, an exception unknown. It replaces the old
// `confirm:yes`, which any agent could pass. A GitHub Actions workflow_dispatch run whose job runs in
// the protected GitHub Environment is the person's own click (lib/release-gate.mjs ciDispatch, the
// same checks mirrored in Ruby), so the helper lets it through and says so.
// The generated Ruby is plain ASCII and names the encoding of each text file that it reads: without a
// UTF-8 locale (LANG=C), Ruby takes a file for US-ASCII.
// Kept in its own module so the Play and Apple Fastfiles share one copy.
import { JS_UPLOAD_REFUSAL, JS_UPLOAD_RUBY } from "./js-upload-rule.mjs";
import { PROTECTED_RELEASE_ENVIRONMENTS, RELEASE_ENVIRONMENT_VAR } from "./release-gate.mjs";

const PLAY_KEY_RUBY = `# The key file of the approved account. Stated by a lane, it wins over any other sign-in setting.
def pd_play_key
  file = $pd_approval && $pd_approval["accountFile"]
  return nil unless file # GitHub Actions, or no account was named: the Appfile and settings choose
  now = File.file?(file) ? "play-sa:#{Digest::SHA256.file(file).hexdigest[0, 16]}" : "none"
  UI.user_error!("#{file} is not the account that was approved") unless now == $pd_approval["account"]
  file
end

`;

const PRIVATE_HOME_RUBY = `# Runs the block with a home folder of its own when it sends an app without a Mac: there, fastlane can
# write the Apple key into the key folder of the home folder and then delete that whole folder. Apple's
# Transporter is a Java program, so it is told the same folder. Nothing in it stays behind.
def pd_private_home(file)
  return yield if file.nil? || FastlaneCore::Helper.mac?
  # store-deploy.mjs gives a path that Java can read. expand_path would undo a Windows short name.
  given = $pd_approval && ($pd_approval["home"] || File.expand_path("home", File.dirname(file)))
  home = (given || Dir.mktmpdir("pd-home-")).tr("\\\\", "/")
  FileUtils.mkdir_p(home)
  own = { "HOME" => home, "USERPROFILE" => home }
  # Of two options that say the same, Java takes the last; the other two variables win over the first.
  %w[JAVA_TOOL_OPTIONS JDK_JAVA_OPTIONS _JAVA_OPTIONS].each do |k|
    next unless k == "JAVA_TOOL_OPTIONS" || ENV[k].to_s.include?("user.home")
    own[k] = "#{ENV[k]} \\"-Duser.home=#{home}\\"".strip
  end
  p8 = ENV["APPLE_ASC_KEY_P8"].to_s
  own["APPLE_ASC_KEY_P8"] = File.expand_path(p8) if p8.start_with?("~")
  before = own.keys.to_h { |k| [k, ENV[k]] }
  begin
    ENV.update(own)
    yield
  ensure
    before.each { |k, v| ENV[k] = v }
    FileUtils.rm_rf(home)
  end
end

`;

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

${JS_UPLOAD_RUBY}
def pd_release_approval!(lane, extra)
  app = extra.include?("--artifact") ? extra[extra.index("--artifact") + 1] : nil
  UI.user_error!("#{lane}: ${JS_UPLOAD_REFUSAL}") if app && pd_js_game?(app)
  if pd_ci_dispatch?
    UI.important("#{lane}: approved by the workflow_dispatch run of #{ENV['GITHUB_ACTOR']} (run #{ENV['GITHUB_RUN_ID']}, environment #{ENV['${RELEASE_ENVIRONMENT_VAR}']})")
    return nil
  end
  failed = nil
  out = pd_release_cli("lane-approval", "--store", "${store}", "--lane", lane.to_s, *extra, "--sends-copy", "--pid", Process.pid.to_s,${store === "apple" ? '\n                       "--private-home", Fastlane::VERSION,' : ""}
                       error_callback: ->(r) { failed = r.to_s })
  res = begin
    JSON.parse(failed || out.to_s)
  rescue StandardError
    {}
  end
  return res if failed.nil? && res["status"] == "approved"
  what = res["status"] == "approval_required" ? "needs the person's typed approval" : "was refused"
  UI.user_error!("#{lane} #{what} (#{res['status'] || 'no answer'}): #{res['detail'] || failed || out}. " \\
                 "Next: #{res['next'] || 'fix that, then run the lane again'}")
end

# The app that was approved. A lane names it, so no Appfile or setting can choose another one.
def pd_app
  name = "${store === "apple" ? "APPLE_APP_BUNDLE_ID" : "GOOGLE_PLAY_PACKAGE_NAME"}"
  return ENV[name] unless $pd_approval # GitHub Actions: without the variable, the Appfile
  UI.user_error!("the approval names no app: set #{name}") if $pd_approval["app"].to_s.empty?
  $pd_approval["app"]
end

${store === "play" ? PLAY_KEY_RUBY : PRIVATE_HOME_RUBY}# Yields the file to send: the private copy that store-deploy.mjs made of the approved file, so a file
# that changes in the project meanwhile is never sent. lane-outcome deletes the copy.
def pd_with_release(lane, extra = [])
  approval = $pd_approval = pd_release_approval!(lane, extra.map(&:to_s))
  file = extra.include?("--artifact") ? extra[extra.index("--artifact") + 1] : nil
  begin
    if approval && file
      file = approval["artifact"]
      UI.user_error!("#{lane}: store-deploy.mjs gave no copy of the approved file") if file.to_s.empty?
    end
    ${store === "play" ? "yield file" : "pd_private_home(file) { yield file }"}
  rescue Exception => e # rubocop:disable Lint/RescueException - the outcome is unknown either way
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
