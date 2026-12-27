# What's New

Release notes for the PlayDreams harness: what changed **for you** and why it matters. Newest
first.

---

## v1.224.0 — 2026-12-27

**See what a new Godot version changes before you move to it, and compare your game with the old one after.**
You need to do nothing.

### Added
- **Look before you upgrade Godot.** `/upgrade-engine 4.8 --report` lists the native plugins to check, the
  files that name the Godot version and what changed in Godot. It changes nothing.
  [Engine setup](docs/engine-setup.md).
- **A new Android build template without losing your changes.** `android-template-replace.mjs` lists what
  you changed in the old one. With `--apply` it installs the new one and keeps the old folder.
- **Compare two Android builds.** `compare-android.mjs` shows what differs in size, permissions, Android
  versions, native libraries and Godot plugins.
- **Compare two test runs.** `compare-test-runs.mjs` shows which tests fail only since the upgrade.
- **A short list after the upgrade** of what to check by hand: saves, purchases, a way back and playing on a
  phone.

### Changed
- **Going back to an older harness version is faster.**

### Fixed
- **A game in a subfolder of its repository uses its own `.env`,** also in a Git worktree. Before, the
  worktree read the one at the top of the repository. That one now only fills in missing keys.

## v1.223.3 — 2026-12-27

**Your `.env` is better protected, and a Godot upgrade is easier to check.**

### Do this after you update
- **Does your game use our safe-area sample, `_safe_area_insets()`?** On desktop and in tests without a
  window it gave wrong margins, and the layout could move off the screen. Phones were right. The fix is two
  lines after the one that sets `safe`: `if not OS.has_feature("mobile") or not safe.has_area():` and,
  indented below it, `return {"left": 0.0, "top": 0.0, "right": 0.0, "bottom": 0.0}`.

### Added
- **A warning before an Android export after a Godot upgrade.** It says when the build template in your game
  is from another Godot version, and how to replace it. It also names missing Android Build Tools.
  [Engine setup](docs/engine-setup.md).
- **More Godot 4.8 notes for Claude:** layout tests without a window, touch scrolling, new texture import
  settings and the new Android build template.

### Changed
- **`/upgrade-engine` shows which project, game folder and Godot it uses.** Started in another Git worktree
  than your session, it stops, changes nothing and asks which one you mean.

### Fixed
- **Some everyday PowerShell commands could read a `.env` without being stopped.** They are refused now, and
  so are a few similar commands in Bash.
- **A finished Godot import counts as finished,** also when Godot crashes while closing. You get a warning. A
  failed import no longer passes because of files from an earlier one.
- **Fewer false alarms.** You can mention `.env` in a review prompt, search for the word in a log or check
  that the file exists.
- **New projects no longer get an empty `.playdreams/var/tool-currency` folder.**

## v1.223.2 — 2026-12-27

**Updating a project from the public repo no longer asks about a file you never changed, and the guides
are shorter.** You need to do nothing.

### Changed
- **Shorter guides and release notes,** corrected for everything since 1.211.0. They now say that every
  engine ships to web, Android and iOS.
- **Contributing with Claude Code.** In a clone of the public harness repo, Claude can now change the
  harness's scripts and hooks and run `npm test`. In your game they stay protected.
  [How to contribute](CONTRIBUTING.md).

### Fixed
- **No needless question when you update from 1.211.0 or older.** The update asked about its own
  `update-harness.mjs`, although you had not changed it.

## v1.223.1 — 2026-12-27

**Nothing changes for your game.** Only the tests we run before a release were completed.

## v1.223.0 — 2026-12-26

**Big games are no longer cut off, and a live game stays approved.**

### Added
- **Release without a check that could not be made.** The refused upload shows a line such as
  `approve release rel_...`. Type it in the chat. It covers that build, store and track for 24 hours; the
  upload still needs its own yes. For Unity it works on the internal track only.
- **Try an answer before you decide.** When an update has a question, Claude can test the answers on a copy.

### Changed
- **Big games are no longer cut off** while they build, import, start or run their tests.
- **A real build counts as the test build.** You don't build a platform twice.

### Fixed
- **A game you already built or released counts as approved,** each platform on its own.
- **A crash of Godot while closing no longer fails a finished build.**
- **Analytics keys that belong in the app stop no build** (GameAnalytics, Adjust, Singular, devtodev,
  Facebook).
- **The guards judge what a command does, not the words in it.** Searching for a guarded name works.
  Commands that change something, such as `sdiff -o`, no longer pass as "only reading".
- **Old harness tests no longer fail in your project.** An update removes those you never changed. One you
  changed that no longer fits gets the ending `.old`.
- **Messages after an update reach you again.**
- **Harness memory notes can be committed** in projects whose commit check refuses `wip/` paths.

---

## v1.222.1 — 2026-12-26

**Findings no longer stop your builds, and an update is one command.** Only a password or key inside the
game stops a build, until you decide.

### Do this
- **To update:** commit your open files, type `/update-playdreams-harness`, and restart Claude Code when it
  is done. The first messages still come from your old version.
- **Did you approve an exception for a release before?** Approve it again if you still need it. An
  exception now names the checks it covers.
- **Do you build for iPhone with GitHub Actions?** The update may show a small edit for your workflow file.
  Make it yourself. Without it, that workflow still stops when a check finds something.
- **Did an earlier version move your Godot game to a newer version?** Look at `config/features` in
  `project.godot`. Your Git history shows the old value.

### Added
- **One update command.** Claude tries the update on a copy, settles what is no real conflict, checks that
  every part loads and then writes everything at once. [More about updates](docs/updating-and-removing.md).
  - **Real conflicts are one set of questions:** keep yours, take the new one, or combine them.
    **"Take the new one" removes your changes in every file the question names.**
  - **It repairs itself.** If the update is cut off, your old version comes back.
  - **Undo.** Say "undo the harness update". A file you changed since then stays, and is named.
  - **A `.claude/settings.json` with comments stays as it is.** The update names the entries to add by hand.
- **A password or key inside your game stops the build until you decide.** Anybody who has the app could
  read it. The message says where it is, never its value. Keys that belong in an app, such as Firebase's,
  are fine. [More about this](docs/publishing.md#what-can-stop-a-build).
- **Set your Godot program without editing `.env`:** ask Claude, or run
  `node .playdreams/scripts/set-godot-bin.mjs "<path>"`.

### Changed
- **Findings are warnings, on every platform and engine.** Missing icons, open approvals, failed checks,
  debug settings or another engine version no longer stop a build. A Windows `.zip` or a signed Android
  file is kept when a check fails. This replaces stricter rules in the older notes below. A store upload
  still refuses serious findings. Real iOS and Unity builds were not run.
- **Android and iOS no longer wait for each other.**
- **An exception for a release covers only the checks it names.**
- **JS games: the first release tells you the version code.** You no longer type it.
- **Better script checks.** Code after a `#` inside a GDScript string is now checked, so you may see new
  findings.

### Fixed
- **Your game's Godot version no longer changes by itself.** When the versions differ, Claude tells you
  once and you choose: stay, or move with `/upgrade-engine`. `/upgrade-engine --fix-record` corrects a wrong
  record without a test run.
- **`/upgrade-engine` lists failing tests by name,** so you can accept one you already know.
- **Android test builds work when your upload key is set up.** They use only the debug key.
- **A Godot game without an icon passes its test build,** with a warning.
- **No more false "asset pack 'build'" error** for Android release builds with Godot 4.8.
- **On Windows, the signature of an Android test build is really checked.** Before, the check never ran.
- **Fewer harmless commands are blocked,** and a refusal names the part it refused.
- **CivCharts keys are removed from everything the harness sends,** and found inside a build.

## v1.222.0 — 2026-12-25

**Hits, jumps and wins in your game can feel better.** New JS game apps run in full screen.

### Do this after you update
- **Does your Godot game use an effect recipe,** such as screen shake, squash or the hit flash? It keeps its
  old script. Ask Claude to replace it with the new recipe.
  - `vfx-manager` and `juice-animation-catalog` now also need the script of the `screen-shake` recipe.
  - A camera script of your own that extends `screen_shake.gd` must extend `Camera2D` instead. Old
    `camera.shake()` calls keep working.
- **Do you have scripts that start `claude -p`?** Set `PLAYDREAMS_STUDIO_WAKE=0` for them. Otherwise a
  finished run can stay open for up to 8 hours while the Art Studio is open.

### Added
- **A guide to game feel:** hit freeze, shake, squash, springs, sparks and flashes, with starting values.
  Jen uses it when she plans effects. The Unity parts were not run in Unity.
- **The Phaser starter has these effects built in.** Prototypes you already have are not changed.
- **Reduced motion in both web starters.** It follows the device setting; key M switches it.
- **JS games run in full screen on the phone.** You can switch it off. An app you made earlier stays as it
  is ([how to change it](docs/publishing.md#try-it-on-your-phone)). Tried on emulators with Android 14 and
  17, not on a real phone.
- **One command runs a feature's tests and records the result:** `test-first.mjs run`.

### Changed
- **Safer flashes.** The effect examples and web starters no longer flash the whole screen, and a character
  blinks 3 times a second after a hit.
- **Calmer starting values in the Godot recipes:** a sound's pitch changes by 5% instead of 20%, and a late
  jump counts for 100 ms instead of 75.
- **Store builds of Godot and Unity:** a debug or http setting that can't be read as "off" is now reported.
- **Agents leave the harness's own scripts and test records alone.** To change `.playdreams/scripts` or
  `.playdreams/hooks` yourself, use your editor or the `!` prefix.

### Fixed
- **Godot effects:** the camera returns to its centre, springs run at the same speed on every screen, and
  the white hit flash is visible.
- **An APK next to your AAB no longer blocks the upload plan.** If the APK is newer and from another commit,
  the plan asks you to build the AAB again.
- **Fewer false alarms** for everyday commands such as `rm *.png`, `find` and `xargs`.
- **A finished video is no longer imported twice** when two sessions work on one project.
- **A batch of images goes on** when another session already collected one of them. An image with an unknown
  outcome still counts against your budget.
- **An effect plan can name web as its engine.**

## v1.221.0 — 2026-12-25

**Your game can have its own effect, such as a wet coat, with sliders in the Characters studio.**

### Do this after you update
- **Is the Companion open?** Restart it, so that it protects the new list of secret files.
- **Did you add your own rules to `_dev-story-harness-wrapper.md`?** `/execute-plan` no longer pastes that
  file. Move them to `.playdreams/workers/pd-implementer.md` (writes code) or `pd-reviewer.md` (reviews it),
  then run `node .playdreams/scripts/projection-build.mjs`.

### Added
- **Your own effect in the Characters studio.** Ask Claude, or run
  `node .playdreams/scripts/studio-extension.mjs new wet-coat` in a three.js or Unity game. You get a first
  version to build on. For Godot, [set it up by hand](docs/art-studio-characters.md#add-your-own-setting).
- **Check that it works:** `studio-extension.mjs check local-wet-coat --live`. Not tested in an open Unity
  editor.
- **An update preview names the studio extensions that need changes.**
- **Only install extensions you trust:** they are code in your game.

### Changed
- **Shorter instructions for the agents that build and review (Godot and Unity).** To go back, set
  `"implementerBrief": { "paste": true }` in `.playdreams/config.json`. A later version will remove this
  way back.
- **More secret files are protected,** such as `credentials.json`, `client_secret*.json`, `.netrc` and
  copies like `.env~`. `.claude/settings.local.json` stays readable, so don't keep keys in it.
- **A secret file can't slip into a commit, a GitHub text or an upload** by the ordinary ways.
- **Agents can't copy, move, unpack or download files over the harness's own scripts,** or write the record
  of your release checks by hand. If you want a refused command anyway, run it with the `!` prefix.

### Fixed
- **Fewer false alarms from the guards** for GitHub commands, amended commits and process searches.
- **A session inside a worktree can create another one beside it.**

## v1.220.0 — 2026-12-25

**Cleaning up finished worktrees no longer loses new files.**

### Added
- **Web games: UI screens from design files.** The `web-ui-generation` skill turns small design files into
  HTML screens over your game. A complete pause screen is included.

### Changed
- **Updates check the downloaded files faster.**

### Fixed
- **A finished worktree with a file you had not committed now stays,** and the reason is shown.
- **Links are safe when a worktree is removed on Windows.** Nothing is deleted through a linked
  `node_modules`.
- **Blender tools leave no `__pycache__`** folders in the harness.

## v1.219.1 — 2026-12-25

**The fastlane lanes for Godot and Unity work on a computer without a UTF-8 language setting.**

### Do this after you update
- **Does fastlane warn about your locale?** Move your `fastlane/Fastfile` away, run
  `store-deploy.mjs init --store play` (or `--store apple`) and copy your own changes into the new one.
  `init` writes the lanes of one store. If you use both, bring the other store's lanes back by hand.

### Changed
- **Uploads refuse a track name with a colon.**

### Fixed
- **A lane no longer refuses an external TestFlight build with a wrong reason** on such a computer.
- **The advice to run `init` again names the store.** Without `--store`, the command stops.

## v1.219.0 — 2026-12-25

**Uploading to a store works again for Godot and Unity, and Google videos are made with Gemini Omni.**
Every upload and promotion had stopped with the error "must be a sha256 hex digest".

### Do this after you update
- **Do you use the lanes in `fastlane/Fastfile`?** The older file is refused for uploads of an app. Move it
  away, run `store-deploy.mjs init --store play` (or `--store apple`) and copy your own changes into the new
  one. `init` writes the lanes of one store. If you use both, bring the other store's lanes back by hand and
  upload with `store-deploy.mjs upload`, which needs no Fastfile.
- **Do you have a Supplyfile, a Deliverfile or fastlane variables?** `upload` no longer uses them. Give those
  choices as options.
- **Keep the exact file you uploaded until it is promoted.** A promotion checks that file.
- **Did you edit your Fastfile and upload to Apple from Windows?** Back up
  `.appstoreconnect/private_keys` in your home folder first: fastlane can delete it. `upload` and the new
  lanes protect it.

### Changed
- **Google videos are made with Gemini Omni 1.2 Flash.** Google shut Veo down on October 22, 2026. Omni
  makes 3 to 10 seconds at 720p. A clip reserves $0.26 to $0.75, then your budget records the real price. Wan
  2.2 stays the default and is cheaper. We tested one real clip: 3 seconds for $0.22.
- **Your monthly limit for Veo also holds for Omni** until you set one for Omni.
- **A paid video no longer gets lost** when you close the session, lose the connection or can't open the
  file. The studio keeps asking for it, also in later sessions.
- **A video that arrives late doesn't replace the take you chose meanwhile.** It is saved and Claude tells
  you.
- **The Generate window follows a slow video to its end.** RunComfy jobs can be cancelled while they wait.
- **You can redo an old Veo video with Omni.** Claude shows the model and price first.

### Fixed
- **The fastlane lanes run the same checks as `upload`.** Before, a build that no check had seen could go
  out.
- **Only the file you approved is sent,** never a newer build or one that merely lies in the folder.
- **The approval names what is really sent:** the account, and "everyone on the track" when a Google Play
  upload has no `--rollout`. It also says when a build isn't checked.
- **A mistyped option no longer sends a release.** `--rolout 0.1` used to go to everyone on the track.
  `store-deploy.mjs` now refuses options it doesn't know.
- **`--testflight` can no longer submit your game for App Store review.** It is refused together with
  `--submit`, and without a file.
- **`upload` and the lanes sign in with the account the approval names.** For Apple that is the App Store
  Connect key from the Keys page.
- **The approval for your own Fastfile names the fastlane settings that can change what is sent.**
- **A promotion takes the build from the last track the harness recorded,** else internal. `--from-track`
  names another. If the harness can't tell which build is in the store, it stops and says what to do.
- **An iPhone app can be sent from Windows or Linux.** The harness says what is missing before you approve.
  We never tested a real upload this way, so a Mac or GitHub is still recommended.
- **A refused upload says why.**

### Good to know
- **Older video jobs may now be collected.** Their price counts on the day they arrive.
- **A Veo video that was still being made is lost.** Its price stays counted in your limits.
- **Google keeps a copy of each video** with its prompt and pictures, for 55 days by default.

---

## v1.218.0 — 2026-12-25

**Build Godot games for Windows, and test and build Unity games without opening the editor.**

### Do this after you update
- **Do you want Windows builds of your Godot game?** Install Godot's export templates for your exact
  version, then ask Claude to add Windows as a target.
- **Do you want Unity builds from the command line?** Add a build profile in Unity: File > Build Profiles.

### Added
- **Windows builds for Godot.** `export-windows.mjs --add-preset` adds the preset, and `--release` makes a
  `.zip` for players. On Windows, the harness also starts the game for a few seconds. Play it yourself too.
  The game is not signed, so Windows shows a warning. [Steps](docs/publishing.md#windows-godot).
- **Unity tests with the editor closed.** `unity-test.mjs` runs your EditMode and PlayMode tests.
- **Unity builds for Android and Windows.** `unity-build.mjs` works in a copy, so your project stays
  unchanged. It can't sign for Google Play yet, and it doesn't build for iOS or the web.
- **You can allow one Godot build that is too new to check.** The message shows the command. Only you can
  run it.

### Changed
- **Updates check the installed scripts faster.**

### Fixed
- **Releases made with Godot 4.7 or later** were refused by the art check, even with approved art.
- **Android bundles from Unity 6's default settings** failed the package check, although they were fine.
- **An update without a PlayDreams key** changed `migrations.json` every time.

---

## v1.217.0 — 2026-12-24

**Your Phaser or three.js game can become an Android app.** iOS goes through Capacitor too, on a Mac or a
service such as GitHub Actions.

### Do this after you update
- **Do you use fastlane with this harness?** Make a new `fastlane/Fastfile` as described under v1.219.0.
- **Did you set `launchSmoke.minEdgeDensity` below 0.006?** That is now refused. Raise it to 0.006 or more.

### Added
- **A test app on your phone.** `mobile-release.mjs debug --install` builds, checks and starts it over USB.
  It never uninstalls anything, so saved games stay.
- **Live changes on the phone:** `mobile-release.mjs run --live`.
- **A signed file for Google Play.** `mobile-release.mjs release` signs with your own upload key and checks
  the finished file. Once you publish, you can't go back to lower version codes.
- **Capacitor 8 to 9 in one command:** `mobile-release.mjs upgrade --to 9`. Players with Android 7 get no
  more updates after it.
- **[A guide](docs/publishing.md#phaser-and-threejs-games) and a `web-release` skill,** so you can just ask
  Claude. You need Node 24, Java 21 and the Android SDK. `capacitor-doctor.mjs` says what is missing.

### Changed
- **You upload Phaser and three.js games yourself** in the Play Console. The harness prepares the folder.
- **The upload folder holds only the app that was checked (every engine).** Files you put there are moved to
  a `-kept-` folder. A folder you choose with `--out` must hold nothing else.
- **The blank-screen limit of the launch test can be set for one app.**
- **A failed Google video counts at its full price** in your limits.

### Good to know
- **Closing a session can lose a paid request that is in progress,** and its price stays counted. Let
  running images finish first, also those of other sessions. [Details](docs/costs-and-budget.md).
- **These Android apps are not tested on a real phone or in Google Play yet.** Start with the internal test
  track.

### Fixed
- **The harness no longer sends a paid request again by itself.** A job with an unknown outcome stays counted
  in your limits, and `pd_status` lists it.
- **Another session continues a video or image job whose number was saved,** without paying again.
- **The web dev server really stops on Windows.**
- **The Art Studio's background server stops when your session ends.**
- **Google Play promotions and listing pushes** no longer pick up app files that lie in the folder.

---

## v1.216.0 — 2026-12-24

**A feature can't be marked done without proof, and you choose which model does each kind of work.**

### Do this after you update
- **Did you edit `model-router.mjs`?** The update moves your model choices to `routing` in
  `.playdreams/config.json`. Check that section once. Your old file is in `.playdreams/var/update-backup/`.
  Going back to 1.215.1 or older? Restore it, because those versions ignore `routing`.

### Added
- **Choose the model for each kind of task** under `routing` in `.playdreams/config.json`, then run
  `node .playdreams/scripts/projection-build.mjs`. [Details](docs/costs-and-budget.md).
- **Broken Godot scripts are named at the end of the turn.** It's a warning, and it needs Git.

### Changed
- **Marking a feature done asks for the proof first (production projects):** a smoke run, tests and a
  capture that are newer than the code. Only you can close a feature without it; it then shows as "done, not
  verified". [How to](docs/troubleshooting.md).
- **Godot and Unity projects load only their own engine's rules.** To change them, edit
  `.playdreams/engines/<engine>/doctrine.md`.
- **`/write-plan` no longer needs the superpowers plugin.**
- **Commands that can't work in your project are no longer listed.** [To list them
  all](docs/updating-and-removing.md).

### Good to know
- **A model the harness doesn't know has no rank.** Its reviews are recorded as "rank not checked".
- **Without Godot on the computer, a Godot feature can still be marked done.** The command says that it
  couldn't verify it.

### Fixed
- **A child agent gets its whole brief.** Notes from memory are left out first when the text is too long.

## v1.215.1 — 2026-12-24

**Small fixes to the safety guards, mostly for Linux.**

### Fixed
- **Linux: `tar cz . > /dev/stderr` is refused when the folder holds a `.env`.** It could print the file.
- **`git commit -F /tmp/message.txt` is no longer refused** when the message names a protected file.

---

## v1.215.0 — 2026-12-24

**Paid video is held to your spending limits, and Jen can make images again in web projects.**

### Do this after you update
- **Web project? Set a spending budget** before you ask Jen for images: Spend limits on the Art Studio
  Settings page, or a line in `.env` such as `SPRITE_STUDIO_MAX_USD_PER_DAY=1`. Without one she stops with
  `BUDGET_NOT_SET`.
- **A web build is refused because of an old folder?** An older `dist/` with a key in it stops every build
  until you delete it. If you ever uploaded it, replace the key.
- **Uploaded a prototype's own `dist/` before?** Its source maps show your source code. Build the shareable
  version with `web-release.mjs` and replace the upload:
  [Publishing](docs/publishing.md#web-release-phaser-and-threejs).
- **Published a web playtest online? Delete the old `.map` files from your storage bucket.** They hold your
  source code, and publishing again doesn't delete them.
  [Steps](docs/publishing.md#web-playtests-in-the-companion).

### Added
- **A note when a copy or zip on this computer takes your `.env` along.**

### Changed
- **Sending a folder with a `.env` in it off this computer is refused.** Leave the file out
  (`--exclude .env`), or run the command yourself with the `!` prefix.
- **A command too long or too nested to check is refused.** Ask the agent to split it.
- **Agents can't call Tripo, Meshy or Suno directly** in Godot and Unity projects. Those calls went around
  your spending limits.
- **Refusals say what was refused, why, and what you can do.**

### Good to know
- **The secret guard stops accidents, not every way to read a file.**
  [What it doesn't see](docs/troubleshooting.md#hooks-blocking-you).

### Fixed
- **Paid video counts against your limits.** Each request is checked against your run, daily, monthly and
  per-model limits before it is sent.
- **Jen's images in web projects** use `gpt-image-2.5-flare`, at under a cent an image.
- **Every web build the harness runs gets the full secret scan.** [Engine setup](docs/engine-setup.md).
- **Your source code stays out of shared links and web playtests.** If a source map is inside a script,
  nothing is published.
- **The Companion refuses `.env` files, signing keys and `.git`.** Restart an open Companion.
- **The Godot capture window stays hidden on Windows,** and tall screenshots come out at the right size.
- **Fewer false alarms from the guards.**

## v1.214.0 — 2026-12-24

**"Done" now means the current code was checked, and updates keep the files you edited.**

### Changed
- **"Done" follows your code (Godot and Unity, production projects).** If you change code after a feature is
  done, the turn stops once and names the checks to run again. End the turn again to accept the change
  without them.
- **A safety check that fails now blocks that action** instead of letting it through (Claude Code 2.1.295 or
  later). If `node` or a hook file is missing, everything the agent tries is blocked: restore it, or change
  `"onFailure": "block"` to `"continue"` in `.claude/settings.json`. Don't delete the line; updates add it
  back ([Troubleshooting](docs/troubleshooting.md#hooks-blocking-you)).
- **New Godot projects start without the GoPeak editor bridge.** [How to add
  it](docs/recommended-mcps.md).
- **The telemetry notice is corrected**, so you see it once more. It says which text is sent, and that
  uploads made with a PlayDreams key are linked to your account.

### Fixed
- **Updates keep every file you edited.** Game data you tuned is kept, merged, or gets the new version beside
  it. Any other harness file you edited is copied to `.playdreams/var/update-backup/` before it is replaced.
- **"Already up to date" lists every `.harness-new` file** you haven't resolved.
- **Updating works after a Git rollback.**
- **Merged skills and agents work right after an update.**
- **Hooks that hang stop after 30 seconds** instead of hours.
- **A finished Unity feature can end its turn,** and a Unity test result needs real test counts.
- **Helper agents that start at the same time get their own instructions.**
- **Your project's name is removed from text the harness sends**, and notes marked "this project only" are
  no longer uploaded.

## v1.213.0 — 2026-12-24

**The 3D Character Studio shows your game's own effects, has a better stage, and signs in more safely.**

### Do this after you update
- **Restart every open Art Studio** in all your projects, and close old studio tabs. Only a new studio keeps
  its session key away from other programs.
- **Godot game with characters from the studio?** Ask Claude to **update the PlayDreams import script in
  your Godot game and reimport the characters**. By hand: run
  `node .playdreams/scripts/characters-engine.mjs install`, then select each character's `.glb` file in
  Godot, open the **Import** tab and click **Reimport**.
- **`JEN_DEFAULT_ART_TOOL` in your `.env`?** It is obeyed now. With `runcomfy`, images run and bill on
  RunComfy. Remove the line to use OpenAI. `comfyui-local` no longer works: choose `openai`, `google` or
  `runcomfy`.
- **Screens exported from Figma before v1.212.0?** Read each screen again before you export. The first export
  asks whether to keep or replace your old file.
- **Godot hangs on import?** Run `node .playdreams/scripts/jen-import-presets.mjs --repair <game folder>`
  from the project folder.

### Added
- **Your game's own look in the 3D Character Studio.** Add settings for your own effects. A three.js game
  shows them live. In Unity, and in Godot on Windows, **Refresh** draws the character.
  [How to set it up](docs/art-studio-characters.md#game-look-and-studio-extensions).
- **A better stage:** front, side and back views, spin, zoom, a list of all clips, stepping by frame, and
  **Save image**.
- **Compare a draft with the current model** with **Workspace** and **Draft**.

### Good to know
- **Only install studio extensions you trust.** An extension is code. In Chrome it can still leak a little
  data through an empty connection.
- **A previewed Godot game runs its own code.** It can read your files and use the network. Preview only games
  you trust.
- **`mobile-release.mjs init` sets up Android.** Capacitor 9 needs Node 24; use `--capacitor 8` on Node 22.

### Changed
- **The studio asks before it drops unsaved character edits.** Reloading the browser still doesn't ask.
- **Studio sign-in is stricter.** After you restart the browser, open the studio again with `/art-studio`.
  Old links and bookmarks don't sign you in.
- **The Companion no longer prints a studio link.** It says how to open the studio.

### Fixed
- **Characters in Godot games keep their small body movements.** Older versions could lose them on import.
  Games you already have need the reimport above.
- **Sound events land on the clip you see.**
- **The guides match the product again.**

## v1.212.0 — 2026-12-23

**Your own changes to the studio survive an update, and the spending cap covers every paid image request.**

### Added
- **Web release for JavaScript games.** `web-release.mjs` turns your game into a static folder for any host:
  `init`, `build`, `verify`, and `smoke`, which plays it in a browser. It works on a copy.
- **Phone app setup with Capacitor 9 or 8.** `capacitor-doctor.mjs` says whether this computer is ready, and
  `mobile-release.mjs init` creates the app project. It doesn't build the app yet.
- **Search, filters, dates and sort for Images and Sprites** in the Art Studio.

### Changed
- **New Figma exporters for Godot and Unity.** Layouts, text and shapes become native parts of the scene.
  What an engine can't draw becomes a picture or is reported. A file you edited by hand is not overwritten.
- **The spending cap covers every paid image request,** however it was started. `auto` quality has no known
  price, so it runs only at a price you approve. An unknown model is refused.
- **`JEN_DEFAULT_ART_TOOL` applies everywhere,** and `gpt-image-2` works through RunComfy again. Local
  ComfyUI is refused.

### Fixed
- **Updates no longer overwrite studio files you edited** (`.playdreams/studio-plugins/`).
- **New sockets, loadouts and face clips reach a Godot game** when the model is unchanged.
- **Import settings that made Godot hang** are no longer written.
  `node .playdreams/scripts/jen-import-presets.mjs --repair <game folder>` fixes older ones.
- **Image prompts:** grouped palettes and short colors such as `#F0F` work, and ordinary phrases are no
  longer cut.
- **On Linux, a cancelled Codex review is seen as finished right away.**

## v1.211.0 — 2026-12-22

**Open the Art Studio with Jen in one step: `/art-studio`.** Uploads no longer carry your project's
name, and the docs are shorter and clearer.

### Added
- **`/art-studio`.** Opens the Art Studio in your browser and starts Jen's own session in a new
  terminal window, with no extra question. If Jen is already running, it doesn't open a second one;
  if her session can't start, a background Jen still answers the studio chat. You can also just tell
  Claude "start the art studio".
- **Name your project in reports (optional).** Set `PLAYDREAMS_PROJECT_ID` on the Keys page (for
  example to your game's name) and reports from this project carry it. Unset, a random id is used.

### Changed
- **Reports name a project only by its id.** Usage telemetry and insights no longer send the
  project's name, folder name or git remote address; each upload carries the project id. When you
  are signed in, the service links reports to your PlayDreams account.
- **Agent lesson sharing is paused.** No lessons are uploaded, and its switch is gone from the Keys
  page and `.env.example`. It will return once it is ready.
- **The insights switch explains itself.** The Keys page now says it reports harness bugs and
  technical problems automatically, and that your game's files are never sent.
- **Shorter, clearer docs.** Every user guide was tightened (about a third shorter) and made
  consistent. The README now opens with what PlayDreams is: a layer under your normal Claude Code
  work, with nothing new to learn.

## v1.210.0 — 2026-12-22

Sign-in to PlayDreams now happens only on the website, with Google or GitHub: the harness never reads
or sends your GitHub CLI token or SSH login. Newer Claude models (Opus 5.6, Sonnet 5.6 and later) work
with no harness update.

### Breaking
- **Website-only sign-in.** `pd-key.mjs login`, `connect --github-device` and `detect-login` are
  retired: they print the website command and exit. Run `node .playdreams/scripts/pd-key.mjs connect`
  and choose Google or GitHub on the page. Keys you already have keep working.

### Changed
- **Nothing from your machine's GitHub or SSH login is read or sent for sign-in.** The GitHub CLI
  token, SSH and device-code methods are removed, and updating removes their files. A built-in check
  keeps them from coming back.
- **The update check reads GitHub credentials only for a source marked private.** Public installs
  check for updates anonymously.
- **Models by family, not version.** Any Opus, Sonnet, Haiku or Fable version gets its family's
  settings and price, so new model releases need no harness update. Prices were refreshed to current
  rates; a model with no known price is shown as unpriced rather than free.
- **Reviews can name a full model id.** A review dispatch naming e.g. `claude-opus-5-6` counts as
  Opus for the reviewer floor.
- **The writing-style check only warns.** A missing concise directive no longer stops a dispatch.
- **Docs:** no registration is needed to start, and the core harness works without the PlayDreams
  server. Connecting is recommended: the free service gives the agents the game-design knowledge
  base, the CC0 asset library and the hosted templates. A short section explains how not to connect.

### Fixed
- `connect --switch` opens the browser again.
- A new sign-in no longer overwrites a key an older version left half-finished.

## v1.209.1 — 2026-12-21

A maintenance release: nothing changes in how you use the harness.

### Fixed
- **No secret-shaped strings in the public code.** The made-up keys some tests use to check that the
  harness hides secrets are now assembled when the test runs, so GitHub's secret scanning no longer
  flags them in the public repository or in your fork. A new check keeps any such string out of the
  public files.

## v1.209.0 — 2026-12-21

PlayDreams no longer assumes an engine version: it uses the Godot, Unity or web version you actually
have installed, or asks you. Usage telemetry, insights and lesson sharing are now three separate
switches, and the harness has a new public home.

### Added
- **Three independent sharing switches.** `HARNESS_TELEMETRY` (usage), `PLAYDREAMS_REPORT_INSIGHTS`
  (insights) and `PLAYDREAMS_SHARE_LESSONS` (agent lessons), each on by default and each set on its
  own on the Art Studio Keys page. Turning one off stops only its own upload; local logging continues.
  If you had already set `HARNESS_TELEMETRY` to off or none, insights and lessons stay off too unless
  you turn them on. The first-run notice names all three.
- **Godot 4.8 is tested.** Supported versions are 4.6, 4.7 and 4.8; newer ones are accepted and
  labelled untested, never blocked.
- **Installed-engine detection.** The harness reads the version from your Godot executable, Unity
  editor or web packages, and the Godot tools find your installed builds and their matching export
  templates.

### Changed
- **No default engine version, for any engine.** A new project takes the version from the installed
  engine; with none found, `/select-engine` asks which version you'll use or suggests installing the
  latest release. Unity skills no longer pin an editor version.
- **New public home: `github.com/LeanEntropy/playdreams-harness`.** Installs from it update from it,
  with no GitHub token needed.

### Fixed
- The Godot MCP server logs to stderr, so its MCP connection stays clean.
- Godot export templates are matched to the exact release of your Godot executable.
- A selected engine wins over a template pack's own engine; re-installing fills the engine version
  consistently in the config and the ledger.

## v1.208.0 — 2026-12-20

The 3D Character Studio is now complete: Jen can build and change characters for you, and a
character goes into your Godot or Unity game only after you approve it.

### Added
- **Jen can work in the 3D Character Studio.** Every control on the Characters page has a matching
  tool, so Jen can do from the chat whatever you can do with the buttons. Every change records who
  made it.
- **Publish a character into your game, behind the approval card.** The card shows the character,
  its revision, the destination folder and what it installs (sockets, loadouts, items, springs, face
  clips). Approval is tied to that exact plan: if anything changes afterwards, the publish is refused.
- **Godot and Unity runtimes.** `node .playdreams/scripts/characters-engine.mjs install` adds the
  Godot addon or the Unity package to your game. They attach items to sockets, switch loadouts,
  run hair and tail springs, and play face animations, head turns and eye blinks.
- **Engine proofs.** `characters-godot-proof.mjs` and `characters-unity-proof.mjs` publish sample
  characters into a scratch project and read the results back from the engine (Godot 4.8 and
  Unity 6000.7: 10 of 10 checks each).
- **A Blender-style rotation gizmo** for bones, sockets and items: R to rotate, X/Y/Z to lock an
  axis, Ctrl to snap, Esc to cancel.
- **Local Blender jobs** (recolour, rig edits, renders, part splits), off by default. Only you can
  turn them on, from the studio page.
- Set `GODOT_BIN` in your project's environment file to let the harness find Godot.
- New guide: `docs/art-studio-characters.md`.

### Changed
- The Character Studio plugin is updated to 0.169.0 (resizable viewer with size presets).

### Fixed
- Publishing only writes inside your game folder, and a stopped publish removes only the files it wrote.
- Item files that don't match their packaged version stop a publish.

## v1.207.1 — 2026-12-19

A small housekeeping release: nothing changes in how the harness works for you.

### Fixed

- A few tests named a private address or a maintainer's folder; they now use neutral values.

## v1.207.0 — 2026-12-19

Art made in the Studio comes out cleaner and is easier to pick from, and checks you run on a game
tell the truth about what they saw. Tiles get a finishing pass you can preview, backgrounds are keyed
out more reliably, and generated batches show a contact sheet so you can choose at a glance.

### Added

- **Tile finishing pass** with a 3x3 preview, so you see how a tile repeats before you accept it.
- **Cleaner cut-outs:** background keying that follows connected borders, and soft effects (glow,
  smoke) that keep their transparency.
- **Candidate contact sheet** for generated batches, with the intent of each item shown beside it.
- **Paid image jobs remember their provider request id**, so a batch can be reused instead of paid
  for twice.
- **Web smoke proves input matters:** a second pass checks that different inputs lead to different
  outcomes, so a game that plays itself no longer passes.
- **Five-line play contract** in the game brief, with an advisory check.
- **Honest screenshot provenance:** captures and store screenshots record where they came from.
- **Better hand-backs:** the session handoff now carries the launch command, when the game was last
  verified, what was spent, and any known issue.
- **Fail fast on repeats:** a dev task stops early when the same failure happens twice in a row.

### Fixed

- Collected art jobs are copied only into a live checkout of the project.
- Tile and sheet writes are checked; the border key is clearer; animation periods stay sane.
- Job dry runs are read-only, leases are re-checked, and timed-out jobs are collected.
- Paid generation reuses its keys per copy and over the prompt actually sent.
- Smaller fixes to the play-contract check and the store-screenshot provenance check.

## v1.206.0 — 2026-12-17

The harness now keeps you in control without getting in your way. Agents can no longer unlock their
own gates or approve on your behalf; every one of those decisions is yours, from Art Studio Settings
or your `.env`. Install, update and eject no longer risk your files, guards stop wrongly blocking
read-only commands, and your art agent and designer learned from a real game build.

### Breaking

- **A spend limit in your `.env` now works both ways.** `SPRITE_STUDIO_MAX_USD_PER_RUN`,
  `SPRITE_STUDIO_MAX_USD_PER_DAY`, `JEN_MONTHLY_BUDGET_USD`, `JEN_APPROVAL_ABOVE_USD` and
  `JEN_MODEL_MONTHLY_BUDGET_USD` in the project's `.env` used to only lower a limit; they now set it,
  raise included, and win over Art Studio Settings (which shows them read-only with "set in .env").
  A variable set only in the shell can still only lower a limit.
- **Agents may no longer write your `.env`**, nor raise a fix budget, skip the template scan or clear
  a review rejection. Those are yours: see Owner controls below.

### Added

- **Owner controls in Art Studio Settings:** the per-feature fix budget (project default and the
  active feature), **Skip the template scan**, and **Clear** for an open review rejection. They
  apply at once and are recorded as yours. The `.env` equivalents: `PLAYDREAMS_FIX_BUDGET=<n>` and
  `PLAYDREAMS_TEMPLATE_SCAN=skip`. No `!` command is ever required.
- **Downgrade on purpose:** `node .playdreams/scripts/update-harness.mjs --source <older checkout>
  --allow-unsigned` moves a project back to an older harness, with a warning naming both versions.
  A normal update still never goes backwards. Only you can pass the flag.
- **Guards fail closed:** a protected gate that crashes or cannot read its input now denies instead
  of letting the action through, and a turn-end gate that silently stopped running is reported.
- **Approvals only from you:** a spend or release approval typed inside a nested `claude -p` session
  no longer counts; Art Studio's Approve buttons and your own chat still do.
- **Safer install, update and eject:** install never deletes files the harness does not own; update
  keeps a rollback line, has an adopt dry-run and a lock against two updates at once; eject backs up
  your data before removing anything. Template downloads are checked against a pinned hash and
  origin.
- **Codex CLI works in every project;** only owner-only actions are guarded.
- **Jen** proposes only concepts your engine can render in real time and labels paid 3D with its
  source; **Blender** gains imported-GLB inspection and cleanup, and every Blender run is time-bound.
- **Civi** decides small reversible tuning values himself and checks, on request, that the design
  still fits the build.
- **Research** pulls the images and PDF figures that matter and names what it could not find.
- **New games ignore their research `refs/` folder** in git by default.
- **Release signing support** is built in but **off**: updates work as before until a publisher key
  is pinned, and no release needs a signing step.

### Changed

- **Truthful results:** a check that could not run reports `unverifiable`, never a pass; a review
  marked PASS-WITH-FIXES no longer counts as a plain pass; `HARNESS_TELEMETRY=off` stops all uploads.
- **Refusals name your controls first** (Art Studio Settings, then `.env`, then the `!` command).

### Fixed

- **Fewer false blocks:** read-only `grep`, `cat`, `ls`, `sed`, `sort`, brace paths, heredoc commit
  messages and `cd … &&` prefixes no longer trip the budget guard; harmful variants are still denied.
- A Python one-liner could delete a protected key file without being denied; it is denied again.
- Postcard and real-GPU perf scripts no longer run when merely imported.
- Eject no longer leaves a stray `.env.example` behind.

## v1.205.0 — 2026-12-16

Lessons from building a 3D web game, folded back into the harness: honest GPU numbers, visual QA by random camera views, a troubleshooting guide for distant 3D worlds, and screenshots that no longer flood the Art Studio Gallery.

### Added
- **Screenshots tag in the Art Studio Gallery:** captures from the harness's runners, and any `screenshots/` or `captures/` folder in your project, show under their own Screenshots tag. They never appear under All, In Game or any other tag, and they show even when the folder is gitignored. You can also filter for them from the chat.
- **Screenshot limit setting:** how many web captures are kept (default 200; 0, `off` or `all` keeps everything) is now one setting. Change it in Art Studio > Settings > Screenshots, or with `PLAYDREAMS_SCREENSHOT_RETENTION` in `.env`, which wins and is named on the page when it does.
- **Real-GPU performance check for web games (opt-in):** measures frame rate and frame pacing on your real GPU, refuses to report software-rendered fps as a performance number, and keeps two machines from measuring at once.
- **Postcard sampler:** seeded random camera views of a 3D world for visual QA, with an engine-neutral guide and a three.js kit.
- **Distance and atmosphere troubleshooting for 3D worlds:** maps symptoms such as a white dotted forest, a fog wall, LOD pops or mirror-flat water to the mechanisms to inspect.
- **Web testing guide:** the `__GAME_TEST__` hooks for gameplay tests, probe hooks, a dev tweak panel, and three.js notes on depth precision and shader prewarm.

### Changed
- **Web capture and smoke runs name the GPU adapter they used,** so a SwiftShader result is never mistaken for a real one, and capture output is bounded.

### Fixed
- **Art Studio Images page size check:** a size test that the v1.204.2 layout change had pushed over its limit passes again.

## v1.204.3 — 2026-12-16

The Images page shows an image's reference pictures again.

### Fixed
- **Reference buttons in the Images detail panel:** an image made from references now shows a small thumbnail button beside each reference parent; click it to open that reference full size. The buttons never appeared before because of a typo in the image-id check.

## v1.204.2 — 2026-12-16

Art Studio pages open faster: the layout and the chat appear first, then the images and characters fill in, and the Images grid loads small thumbnails instead of full images.

### Changed
- **Layout and chat first on every Art Studio page:** each page shows its layout, placeholders and the chat right away, and the chat connects without waiting for its history. Images load as you scroll to them, and 3D models start downloading once the chat is up. Layout and chat now show 40–60% sooner.
- **Images grid thumbnails:** grid tiles load 256 px thumbnails made and cached by the studio, and the full image loads only when you open one. For 12 images at 1024×1024 the grid now downloads 2.2 MB instead of 29.3 MB. A tile whose thumbnail can't be made shows the full image instead.

Restart the studio (or Claude Code) and open a fresh studio tab to get the changes.

## v1.204.1 — 2026-12-15

The Art Studio chat is back on every page, Jen's terminal opens again when her old conversation is gone, and the 3D character viewer can be resized.

### Fixed
- **Chat pane on every Art Studio page:** the chat disappeared after moving to another page or reloading, and the new Characters page never had it. The studio frame now loads the chat on every page, and a tab that can't connect says so and tells you to reload.
- **Jen's terminal opens:** reopening Jen no longer fails silently when Claude Code no longer has her saved conversation; she starts a fresh session and says so.

### Changed
- **Resizable 3D character viewer:** drag the right edge, bottom edge or corner to set its size; "Reset size" or a double-click on a handle restores the default. The default now fits the window, and your size is remembered in this browser.

After updating, restart the studio (or Claude Code) and open a fresh studio tab.

## v1.204.0 — 2026-12-15

Art Studio gets a 3D Character Studio, and the harness now accepts any Godot or Unity version at or above its minimum, including Godot 4.8 and future releases.

### Added
- **3D Character Studio in Art Studio:** a new Characters tab after Sprites. View and play a character's animations, face shapes and expressions, parts, rig and outfits in a 3D viewer, and keep its sources and revisions. "Set up viewer" downloads the viewer files once, with hash checks.
- **`char_` tools for agents:** 17 MCP tools work on the same characters as the tab. They stay out of the tool list until the project has a character, so projects that don't use Characters pay nothing in context. They appear after the next session or MCP restart.
- **Sketchfab as an asset source:** set `SKETCHFAB_API_KEY` in `.env` (the Keys page does it for you) and the two `char_sketchfab_*` tools appear. Without the key they stay hidden.
- **`/upgrade-engine`:** verifies a Godot version in your project (import, boot smoke, GUT) before recording it as tested for that project. Lowering a version needs an explicit `--downgrade`.
- **Per-screen UI pattern specs for Jen:** Jen studies a genre's reference screens and competitor screens into a checkable per-screen spec (layout, states, presentation), with a competitor-study board and a `patterns.md` template. Gate A can cite these specs.
- **UI done check:** decidable checks on a screen's spec, such as loading, empty and error states, one accent colour and one corner-radius scale, plus a list of the judged ones.

### Changed
- **Minimum engine versions, never a maximum:** Godot 4.6+, Unity 6+ and web Phaser 4+. Newer versions, new majors included, are accepted and labelled "untested" at session start and in `/game-status` until verified. Versions below the minimum (Godot 3.x, Unity 2022.3 and other year versions) are refused. The default stays Godot 4.7.
- **Your project's engine version is never lowered automatically:** the version in `project.godot` and the one your project recorded are kept in step, written all at once or not at all.
- **Visuals first for UI research:** UI or visuals based on other games, videos or images start from those sources' actual visuals; if none are found, the agent stops and says so.

### Fixed
- **`/setup-game` on web games:** setup no longer fails when engine detection has no exact version; it leaves the version out instead.
- **`/select-engine`** refuses up front instead of stopping halfway through a switch when a stored version is below the minimum.

## v1.203.0 — 2026-12-14

Every Codex model now works for reviews with no setup step, and `/orchestrator` reminds the main session exactly when to hand work to a subagent.

### Changed
- **Codex models are tiered by family:** Sol reviews like Opus, Terra like Sonnet, Astra like Fable, including future versions of each family. No per-model approval is needed.
- **Codex reviews never stop for setup:** if your saved reviewer is too weak for the work being reviewed, the review runs on the recommended model and says so in one line. Your saved choice is left as it is; `codex-review.mjs models accept` is now only a way to change the default. Naming a too-weak model with `--model` is still refused.
- **`/orchestrator` carries the delegation rule:** returning to orchestrator mode shows the rule for when to dispatch a subagent and when to work inline, kept word for word in step with the operating manual. Resetting the ownership track now actually runs when the command loads.

## v1.202.3 — 2026-12-14

Another harness-maintenance release: the release test suite no longer mistakes a long upgrade test for a hang. Nothing changes for your game or your workflow.

### Fixed
- **Long upgrade tests stay alive:** the rollback test now reports progress while it runs, so the suite's hang detector no longer stops it partway.

## v1.202.2 — 2026-12-14

A harness-maintenance release: the upgrade tests that guard every release no longer time out on a busy machine. Nothing changes for your game or your workflow.

### Fixed
- **Release upgrade tests on busy machines:** each upgrade scenario now has its own time limit and at most three run at once, so a slow neighbour no longer fails the whole batch.

## v1.202.1 — 2026-12-14

Fixes for v1.202.0's Gallery change and for Node 26. Nothing to do on your side.

### Fixed
- **Gallery scans in large projects:** the new .gitignore check no longer eats into the scan's time budget, so big projects finish their scan instead of stopping early.
- **Starred-art colour follows your theme:** the star used a fixed yellow; it now uses the theme's warning colour.
- **Test results on Node 26:** the harness test runner reads Node 26's new default output, so failing files are named again.
- **Clip import with ffmpeg 9.1:** the import check's sample clip works with the newest ffmpeg.

## v1.202.0 — 2026-12-13

The Art Studio Gallery shows your art again instead of thousands of agent screenshots, and every Claude model your agents dispatch now gets the prompting its vendor recommends.

### Added
- **Agent output filter:** images that git does not track and that have no recorded source (screenshots, comparison sheets and iterations agents leave behind) move out of All into a counted **Agent output** chip. Star one to bring it back.
- **Per-model prompting:** Sonnet, Haiku and Fable subagents now receive their model's published guidance automatically when they start (Sonnet and Haiku verbatim from Anthropic). Opus keeps its existing response-structure directive.

### Changed
- **The Gallery respects .gitignore:** gitignored folders are skipped on every engine, with no settings to maintain. `artStudio.respectGitignore: false` turns it off; `artStudio.gitignoredArt` keeps a gitignored art folder visible.
- **In Game means what the game uses:** on web, only a prototype's `public/`, `src/` and `assets/` count; on Unity, `Assets/` and `Packages/`. Godot is unchanged.
- **Reviews report everything:** the reviewer brief asks for every issue with its severity and confidence; filtering happens afterwards.

### Fixed
- **Release check on Node 26:** the pre-release check reads test results correctly again.

## v1.201.1 — 2026-12-11

Keys and Settings in the Art Studio are always editable now, and budget changes have a full record you can approve, decline or delete from Settings, the studio chat or the terminal.

### Added
- **Budget requests and history:** Settings lists each pending budget change (old → new value, spent so far, who asked, which agent filed it, when it expires) with **Approve**, **Decline** and **Delete**, plus a history of every change and decision. One pending request per limit; a new ask replaces the old one. See [Costs and budget](docs/costs-and-budget.md).
- **Budget in chat and the terminal:** pending requests and history show in the studio chat (Jen's session included) and with `budget.mjs list` / `budget.mjs history`. You can decide a request by typing in the studio chat, or in the terminal with a one-time code from the request's **Terminal code** button in Settings. See [Costs and budget](docs/costs-and-budget.md).

### Changed
- **Asking is never approving:** a request to raise a budget only files it, even if the message says "approved". Approval is always a separate action by you, and agents can't approve on your behalf.

### Fixed
- **Keys and Settings editable:** opening the studio any way (chat, Jen, the studio command) now lets you edit Keys and Settings; before, only `/playdreams-keys` did. Moving between pages or reloading keeps them editable.
- **Approve in Settings:** the Approve button on a budget request works again.

## v1.201.0 — 2026-12-10

The Art Studio now shows 3D models, Nano Banana 3 can cut out and analyse images, and Jen can run in her own terminal with live studio chat.

### Added
- **3D models in the Art Studio:** a new 3D tab between Images and Sprites shows `.glb`, `.gltf` and FBX files, with the same groups, stars, sources and trash as images. Rotate freely with the mouse; **T** turns textures off, **W** shows wireframe, **F** frames the model, **Space** plays animation. The viewer downloads once on first use, checked against a pinned hash. See [Art Studio](docs/art-studio.md).
- **Image analysis:** Nano Banana 3 makes cutouts from a text description, a box or a point, plus surface and depth maps, saved as children of the source image. Every call goes through the usual quote and approval. See [Art Studio](docs/art-studio.md).
- **Jen's own session:** Jen can run in a dedicated terminal and answer the studio chat live. Open, close, check and resume it from chat or the command line. See [Jen's studio session](docs/jen-studio-session.md).
- **Agent notes:** sessions can leave each other notes in the studio chat. They are always labelled as coming from an agent and never count as your approval.

### Changed
- **Telemetry report:** benchmark runs and test installs show as one row each, and worktrees report the project they belong to.
- **Studio answers:** when several sessions could answer a studio message, the first answer wins and a retry never posts twice.

### Fixed
- **3D safety:** models can't make the viewer fetch outside addresses, including through texture and geometry decoders.
- **Jen launch:** session IDs are validated before launch, so a malformed ID can't change Jen's permissions.

## v1.200.4 — 2026-12-09

The Art Studio can now star images and record where each image came from.

### Added
- **Starred images:** star any image from its card or detail view, or ask Jen in chat. Starred images get their own group next to the others, with a count, and stay in their usual group too. Stars are saved in the project. See [Art Studio](docs/art-studio.md).
- **Image sources:** every image shows where it came from, or "No source recorded". Set or change a source from the detail panel or in chat: screenshot from a build, cut out or cropped from another image, imported, hand-made, or other with a note. A cut-out links to its parent image, and the link shows in lineage both ways. A **No source** group finds the images still missing one.
- **Telemetry report date range:** `telemetry-report.mjs` and the telemetry dashboard take `--from` and `--to` (inclusive UTC days), and the central report has a Projects view.

### Changed
- **Automatic sources:** background removal now records the image it was made from. A rescan never overwrites a source you set.
- **Live updates from chat:** a star or source set from chat shows up at once in an open Gallery.

## v1.200.3 — 2026-12-09

Google's Nano Banana 3 joins the image models, with real transparent backgrounds and a 2K size. Every Google image now shows what it really costs.

### Added
- **Nano Banana 3:** a new Google image model you or Jen can pick. It isn't the default. Transparent art comes back as a real transparent PNG, with no colour-key cleanup. See [Art Studio](docs/art-studio.md).
- **2K size:** Nano Banana 3 offers 2K (2048×2048, 1664×2496, 2496×1664) at $0.0504 per image, next to 1K at $0.0336.
- **Prompting guidance:** Jen follows Google's own prompting advice for Nano Banana 3.

### Changed
- **Real Google costs:** quotes for all Google image models show one total that covers the image plus Google's input and thinking-token charges. After each image, you see what Google actually billed. See [Costs and budget](docs/costs-and-budget.md).
- **Same as original:** edits pick the smallest size that covers the source image, so a small image isn't billed at 2K.

### Fixed
- **Google size labels:** the other Google models now list the sizes Google actually returns for portrait and landscape (848×1264 and 1264×848).

## v1.200.2 — 2026-12-09

Updates now come from the repo you installed from. Installed v1.200.1? Run one command once, below.

### Fixed
- **Updates follow your repo:** a project installed from this repo updates from it. v1.200.1 pointed updates at an address that doesn't exist yet, so update checks failed.
- **Private-repo access:** while this repo is private, update checks use your GitHub login, the same access you cloned with.

### Installed v1.200.1? Do this once
In each game project, with a clean git tree, run:

`node .playdreams/scripts/update-harness.mjs --resolve --source=https://github.com/playdreams-org/playdreams-harness.git`

Then restart Claude Code. After that, `/update-playdreams-harness` finds new versions on its own.

## v1.200.1 — 2026-12-09

The first release of the public PlayDreams harness, under Apache 2.0. Paid art now needs a budget you set, you can approve generations from the terminal or the Art Studio, and every image model has a price. New here? Start with [Start making games](docs/start-making-games.md).

### First steps
- **Add your keys:** run `/playdreams-keys` to open the Keys page in the Art Studio, or edit `.env`.
- **Open the Art Studio alongside your session:** tell Claude "run art studio".
- **Set a budget before you generate art:** on the Art Studio Settings page (Budget fields), or ask Claude to file a budget request and approve it. See [Costs and budget](docs/costs-and-budget.md).

### Added
- **Approve spending where you are:** when a generation needs your OK, approve it in the terminal by typing `approve spend spa_<id>`, or on the card in the Art Studio. You are never sent to the studio just to approve.
- **Your daily limit is your pre-approval:** once you set a daily limit (`perDayUsd`), jobs that keep today's spend within it run without asking. Monthly, per-run and per-model caps still stop spending.
- **A Jen listener for the Art Studio:** opening the studio, or running `/playdreams-keys`, starts one Jen subagent that answers the studio chat. Claude checks for a live listener first, so you never get two.
- **Image sizes per model:** the studio lists every size the selected model supports, plus **Same as original** when you edit an image.
- **Licence files in your project:** installs now put the harness `LICENSE` and `NOTICE` under `.playdreams/`, next to the harness files they cover.

### Changed
- **No budget means no paid generation:** with no budget set, every paid job is refused with `BUDGET_NOT_SET` and a note on how to set one. Quotes and dry runs still work. A config that can't be read also stops spending.
- **Prices for every image model:** the models that had no price now have one, and the Art Studio and chat use the same price table. The default gpt-image-2.5-flare is now priced correctly: $0.013 at medium and $0.053 at high quality.
- **Docs:** corrections across the docs and licence notes.

### Fixed
- **Art Studio:** generating no longer fails with `UNPRICED_MODEL` when the same request works in chat. The studio only offers model, size and quality choices that have a price.

