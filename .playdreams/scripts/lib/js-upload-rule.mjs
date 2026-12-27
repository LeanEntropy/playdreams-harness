// The harness never sends a JS (Capacitor) game to a store: its owner does (decision D3). This says
// what a JS game is, for every route that can send an app: release-policy.mjs, store-deploy's upload
// plan, lane-approval, and the generated Fastfile, which repeats the check in Ruby because its GitHub
// Actions route never calls the harness.
// An app is a JS game when its record says so, or when it holds Capacitor's own settings file. The
// second needs no record, so a renamed, copied or never-checked file is known too.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { latestRecordFor, RELEASE_VERIFY, sha256File } from "../release-verify-core.mjs";

const NAME = "capacitor.config.json";
// Where Capacitor puts it: <module>/assets/ in an AAB, assets/ in an APK, the .app folder in an IPA.
const PLACE = String.raw`(?:^|\/)(?:assets|[^\/]+\.app)\/capacitor\.config\.json$`;
export const JS_UPLOAD_REFUSAL =
  "the harness does not upload JS games: upload it yourself in the Play Console";

/** True when a release record belongs to a JS game. Any of its three marks is enough. */
export const isJsGameRecord = (record) =>
  [record, record?.manifestGate, record?.packageAudit].some((x) => x?.engine === "capacitor");

/** True when the zip's own list of files (never the text inside a file) names Capacitor's settings. */
export function isJsGameFile(file) {
  const bytes = readFileSync(file);
  const place = new RegExp(PLACE);
  for (let at = bytes.indexOf(NAME); at >= 0; at = bytes.indexOf(NAME, at + 1)) {
    const head = bytes.lastIndexOf("PK\x01\x02", at, "latin1"); // one row of the list
    if (head < 0) continue;
    const name = bytes.toString("latin1", head + 46, head + 46 + bytes.readUInt16LE(head + 28));
    if (at < head + 46 + name.length && place.test(name)) return true;
  }
  return false;
}

/**
 * Why an app may not be sent, or null: the one question every upload and promotion asks first. Give the
 * `file` to upload, or `version`: the records that recordsOfVersion (release-records.mjs) chose, the
 * same ones the promotion then acts on. `records` are all of them.
 * A version is judged by its records before any file is looked at, because the file at a recorded path
 * can be gone or be another app by now.
 */
export function jsUploadRefusal({ file, version = [], records }) {
  if (version.some(isJsGameRecord)) return JS_UPLOAD_REFUSAL;
  const files = new Set([file, ...version.map((r) => r.artifactPath)]);
  for (const f of files)
    if (f && statSync(f, { throwIfNoEntry: false })?.isFile())
      if (isJsGameRecord(latestRecordFor(records, sha256File(f))) || isJsGameFile(f))
        return JS_UPLOAD_REFUSAL;
  return null;
}

/** True when a project makes JS games: its engine is "web", or a folder given holds a Capacitor app. */
export function isJsProject(folders) {
  const engine = (dir) => {
    try {
      return JSON.parse(readFileSync(join(dir, ".playdreams/config.json"), "utf8")).engine;
    } catch {
      return null; // no project here, or a file that says nothing
    }
  };
  return folders.some((d) => engine(d) === "web" || existsSync(join(d, "mobile", NAME)));
}

const no = (needs) => ({ available: false, needs, blockers: ["js_game"] });
const OWNER_ONLY = "nothing helps here: only the owner uploads a JS game";
/** What preflight offers for a JS game, in the shape of store-deploy's tierAvailability. */
export const JS_TIERS = {
  play: {
    tier1: no(OWNER_ONLY),
    tier2: no(OWNER_ONLY),
    tier3: {
      available: true,
      needs: "the owner, who uploads the bundle folder in the Play Console",
    },
    recommended: "tier3-manual",
  },
  apple: {
    tier1: no("an iOS build, which JS games do not have yet"),
    tier2: no("an iOS build, which JS games do not have yet"),
    tier3: no("an iOS build, which JS games do not have yet"),
    recommended: null,
  },
};

/** The same check for the generated Fastfile. It expects ROOT, and stops the lane. */
export const JS_UPLOAD_RUBY = `# The harness never sends a JS (Capacitor) game: its owner uploads it. This runs before every approval,
# GitHub Actions included. The same check as lib/js-upload-rule.mjs.
def pd_js_game?(file)
  require "digest"
  records = begin
    JSON.parse(File.read(File.join(ROOT, "${RELEASE_VERIFY.replaceAll("\\", "/")}"), encoding: "UTF-8"))
  rescue StandardError
    []
  end
  hash = "sha256:#{Digest::SHA256.file(file).hexdigest}"
  record = records.is_a?(Array) ? records.reverse.find { |r| r.is_a?(Hash) && r["artifactHash"] == hash } : nil
  marks = record ? [record, record["manifestGate"], record["packageAudit"]] : []
  return true if marks.any? { |m| m.is_a?(Hash) && m["engine"] == "capacitor" }
  bytes = File.binread(file)
  at = -1
  while (at = bytes.index("${NAME}".b, at + 1))
    head = bytes.rindex("PK\\x01\\x02".b, at)
    next if head.nil?
    name = bytes.byteslice(head + 46, bytes.byteslice(head + 28, 2).unpack1("v")).to_s
    return true if at < head + 46 + name.bytesize && name.match?(/${PLACE.replace("^", "\\\\A").replace("$", "\\\\z").replaceAll("\\\\", "\\")}/n)
  end
  false
end
`;
