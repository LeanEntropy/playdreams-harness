# Windows export (Godot)

For a project that declares `windows` in its targets. The harness never adds that target itself.

## Build

```bash
node .playdreams/scripts/export-windows.mjs --add-preset   # once, if there is no Windows preset; changes nothing else
node .playdreams/scripts/export-smoke.mjs                  # debug check: "debug build, not for players"
node .playdreams/scripts/export-windows.mjs --release      # the .zip for players, with its .sha256
```

- Each build needs Godot's own template for the exact version and processor, for example
  `windows_release_x86_64.exe` in `export_templates/4.8.stable/`. A missing one is named, file and version.
- Both builds empty their output folder first, then require the `.exe`, its `.pck` (or a pack inside the
  `.exe`, if the preset asks for that) and every `.dll` a GDExtension needs.
- Both start the game for 120 frames without a window, for at most 60 seconds. An error in the output or
  an exit code other than 0 is a finding. Saved games are not touched. No picture is drawn, so play it too.
- `--release` makes and starts the debug build first: a release build of Godot stays silent about some
  script errors, such as a method called on null. Without the debug template they are "not checked".
- The start needs Windows. Elsewhere the answer is "not checked here", never a pass.
- `--release` applies the Android release rules without the store ones: package audit, placeholder art,
  feature checks, `exportSmoke`. What they find is a **warning**, and the `.zip` is kept: read them before
  you hand it out. Only a password or key inside stops the build (`_export-security.md`).
- A pack in a format newer than the harness reads is "not checked" (every target). Only the user can release
  that one file, in their own words and terminal: `node .playdreams/scripts/newer-pack-allow.mjs record-unverified
  --artifact <file> --reason "<reason>"`. The release record says "not checked, allowed by the user". Send
  that file: a rebuild can differ and then needs a new yes.
- Output: `.export/windows/zip/`. Logs: `.export/windows/*.log`. Send players the whole `.zip`.

## Signing

Optional, and the harness does not check it. Godot signs during the export when the preset's
`codesign/enable` is on and Editor Settings > Export > Windows names SignTool (Windows SDK) or
`osslsigncode`. Give the certificate through `GODOT_WINDOWS_CODESIGN_IDENTITY_TYPE`,
`GODOT_WINDOWS_CODESIGN_IDENTITY` and `GODOT_WINDOWS_CODESIGN_PASSWORD`, never in a committed file.

## The warning Windows shows

SmartScreen can warn about a downloaded program it does not know yet. Tell testers to expect it.

- **Unsigned:** no publisher is shown, and each new version starts again with no reputation. Smart App
  Control on Windows 11 can block it outright.
- **Signed:** your name is shown, and reputation carries over between versions signed by the same
  publisher. A new certificate can still warn at first; a costlier EV certificate no longer avoids that.

## Steam

The harness has no Steam upload. Use Valve's own tool from the Steamworks SDK: unpack the `.zip` into the
content folder, describe the app and depot in a build script, then run

```
steamcmd.exe +login <build account> +run_app_build <path to app_build.vdf> +quit
```

Set the build live on a test branch first. Use a separate build account, and never commit its password.
Guide: https://partner.steamgames.com/doc/sdk/uploading
