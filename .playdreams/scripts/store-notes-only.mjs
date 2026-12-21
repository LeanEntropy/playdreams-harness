// store-deploy upload --release-notes-only (I175): push the Play CHANGELOGS (release notes) for one
// already-uploaded versionCode, and nothing else — no binary, no listing text, no images. Before this
// the only way to fix a release note was `--publish-metadata`, which republishes the whole app-level
// listing. A named --version-code is required: supply with no version cannot find the release to
// attach a changelog to ("Could not find release for version code ''", _store-deployment.md).
// Ships no binary, so the release-verify gate does not apply; it IS a listing push, so the
// before-push snapshot is fail-closed exactly as for --publish-metadata (store-deploy preparePush).

// Pure: the upload plan for a notes-only push, in resolveUploadPlan's shape.
export function notesOnlyPlan({
  store,
  track,
  artifact = null,
  versionCode = null,
  publishMetadata = false,
  env = {},
}) {
  const block = (status, reason) => ({ mode: "notes", ok: false, status, reason });
  if (store !== "play")
    return block(
      "notes_only_play_only",
      "--release-notes-only drives Play changelogs; Apple release notes ship with the listing",
    );
  if (artifact)
    return block("notes_only_no_binary", "--release-notes-only ships no binary — drop --artifact");
  if (publishMetadata)
    return block(
      "notes_only_conflict",
      "--release-notes-only and --publish-metadata are exclusive — pick one",
    );
  const vc = Number(versionCode);
  if (versionCode == null || versionCode === "" || !Number.isInteger(vc) || vc <= 0)
    return block(
      "notes_only_version_code_required",
      "--release-notes-only needs --version-code N (the release whose notes to update)",
    );
  return {
    mode: "notes",
    ok: true,
    status: null,
    versionCode: vc,
    opts: {
      packageName: env.GOOGLE_PLAY_PACKAGE_NAME,
      serviceAccountJson: env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
      track,
      versionCode: vc,
      releaseNotesOnly: true,
    },
  };
}

// Pure: the supply argv — changelogs explicitly ON, every other upload explicitly OFF.
export function notesOnlyArgs(opts = {}) {
  const args = [
    "supply",
    "--package_name",
    opts.packageName ?? "",
    "--track",
    opts.track ?? "internal",
    "--version_code",
    String(opts.versionCode),
    "--skip_upload_apk",
    "true",
    "--skip_upload_aab",
    "true",
    "--skip_upload_metadata",
    "true",
    "--skip_upload_images",
    "true",
    "--skip_upload_screenshots",
    "true",
    "--skip_upload_changelogs",
    "false",
  ];
  if (opts.serviceAccountJson) args.push("--json_key", opts.serviceAccountJson);
  if (opts.dryRun) args.push("--validate_only", "true");
  return args;
}
