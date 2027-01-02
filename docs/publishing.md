# Publishing: web and mobile stores

**The harness builds the game and prepares the store listing. For Godot and Unity games it also drives the upload. A Phaser or three.js game you upload yourself. You open the store accounts, make the first submission by hand and press the final publish button.** Nothing publishes by itself, and no store credential is ever committed.

| The harness | You |
|---|---|
| Exports the web build, the signed Android AAB, a Windows `.zip` (Godot) and an iOS CI workflow | Open the Google Play and Apple developer accounts (agreements, tax, banking) |
| Writes the listing text and makes the store images (Dani) | Create the app record on each store (no store API can) |
| Checks every field and image against the store specs | Fill Data Safety, content rating (IARC) and App Privacy in the consoles |
| Builds a ready-to-upload bundle folder | Create the Android upload keystore and keep it outside the repo |
| Uploads Godot and Unity updates through fastlane, after your typed approval | Upload the first Android build by hand |
| | Capture genuine iOS screenshots on a device or the Simulator |
| | Click the final Submit or Publish, and wait for Apple's review |

## What can stop a build

**If your computer can make a build, the harness makes it.** Android, iOS, web and Windows never wait for each other. Missing icons, open approvals, failed checks or another engine version are short warnings. A store upload still refuses a build with serious findings, for that platform only.

Two things stop a build:

- **Something it needs is missing:** the engine, an SDK, an export template or your signing key. The message names it.
- **A password or key is inside the game.** Anybody who has the app can read it. The message names the file and the key, never the value. Take it out: such a key belongs on a server. Keys that belong in an app, such as Firebase's, are fine.
  - **To go on anyway,** type the line from the message in your own terminal. It counts for that finding and the next build of that platform. The upload asks again.
  - **For builds on GitHub,** run the line on your computer with `--ci` at the end and commit the file it names.
  - **Found only in the finished app?** The app is in a folder named `do-not-use-contains-a-secret`.

## Windows (Godot)

For a project that declares the `windows` target. You need Godot's export templates for your exact version.

1. `node .playdreams/scripts/export-windows.mjs --add-preset` adds a Windows preset if you have none.
2. `node .playdreams/scripts/export-smoke.mjs .` makes a debug build, starts it briefly and reports errors. That build is not for players.
3. `node .playdreams/scripts/export-windows.mjs --release` makes the version for players: a `.zip` in `.export/windows/zip/` with its hash, checked and started from the unpacked copy. Read its warnings before you share it.

The start test runs only on Windows, so play the game yourself too. Windows can show a warning for an unsigned game. Signing and Steam: `.playdreams/engines/godot/agent-extensions/_windows-export.md`.

## Web

- **Godot:** `node .playdreams/scripts/export-smoke.mjs .` builds the targets your project declares, using the Web preset the harness generates (do not hand-edit it). The output lands in `.export/web/`. If nothing was built, the result is unverifiable, never a pass.
- **Web engine (Phaser or three.js):** use `web-release.mjs` ([below](#web-release-phaser-and-threejs)). Don't upload the game's own `dist/`: `npm run build` also writes source maps, which show your source code to anyone. To make an Android app of it, see [Phaser and three.js games](#phaser-and-threejs-games).
- **Unity:** you make the WebGL build in the editor. The harness only scans it.

Before you publish any web build, scan it for secrets: `node .playdreams/scripts/env-bundle-scan.mjs <build-dir>`. It prints key names, never values, and does not look inside `.zip` or `.gz` files.

| Exit | Meaning |
|---|---|
| 0 | No known key value was found |
| 1 | A real key value is in the output, or something could not be read. Don't publish |
| 2 | Nothing was checked: the folder is empty or missing, or your project has no key values |
| 3 | You named no folder, or your linked publisher file is missing |

**Share it:** upload the folder to any static host yourself. A Godot web build needs a host that sends the COOP and COEP headers, or the game does not boot.

### Web release (Phaser and three.js)

`<id>` is the folder name under `prototypes/`.

1. **Set it up once:** `node .playdreams/scripts/web-release.mjs init --id <id>`. This writes `release/<id>/release.json`: name, version, web address, size budgets and offline play (`web.pwa`). Commit that file.
2. **Build:** `node .playdreams/scripts/web-release.mjs build --id <id>`. It works on a copy of your game and leaves out source maps. If the game is over its size budget you get a warning, and step 4 refuses that build. It stops only if a password or key is in the files.
3. **Play it:** `node .playdreams/scripts/web-release.mjs smoke --id <id>` runs the built folder in a browser. It needs a game made from the harness templates, and Playwright's browser: run `npx playwright install chromium` in the game's folder.
4. **Check it just before you upload:** `node .playdreams/scripts/web-release.mjs verify --id <id>` confirms that nothing changed since the build, and names the folder to upload.

**Hosting:** set your host to send `index.html` and `sw.js` with `Cache-Control: no-cache`, or players can keep an old version.

**What players can still read:** the code of a web game, without your comments. Phaser builds keep your function and variable names; three.js builds shorten most of them.

### Web playtests in the Companion

The harness uploads a copy of the game without source maps for your testers. If a map is stored inside a script, nothing is uploaded and the message names the file.

**Not caught:** a map saved under another name (such as `maps.json`), a map inside an `.svg` or `.ts` file, and files saved as UTF-16. Keep those out of `dist/`.

**Published a web playtest with version 1.213.0 or older? Delete the old maps yourself.** Testers with the shared login can read your source code in them, and publishing again never deletes a file.

1. Open your Cloudflare R2 bucket (`companion-sites`, unless you set `COMPANION_CLOUDFLARE_R2_BUCKET`).
2. In your project's folder, go to `.playdreams/var/web/companion-builds/` and delete every file that ends in `.map`.
3. If your Vite config had `build.sourcemap: "inline"`, delete the old `.js`, `.css` and `.html` files there too, then publish the playtest again.

## Android build (Godot)

`node .playdreams/scripts/export-android.mjs` makes a debug APK, and `--release` makes a signed AAB for Google Play. For Unity, see [Unity builds](#unity-builds).

- **Upload keystore:** create it once with `keytool` (RSA 2048). Set `GODOT_ANDROID_KEYSTORE_RELEASE_PATH`, `_USER` and `_PASSWORD` on the Keys page (`$playdreams-keys`, **Engine > Android**). Keep the `.jks` outside the repo.
- **Preset:** a project that ships to Play needs a preset named `Android Release` (format AAB). Add it once in the Godot editor.
- **After signing,** a manifest check and a package audit run. What they find is a warning, and the upload refuses that file.
- **16 KB memory pages:** every Android build, also from Unity, Phaser and three.js, warns about native files that Google Play refuses in updates from 1 February 2027. Usually you update the plugin it names. The warning never stops a build or an upload.
- **Test build:** the first store upload of a platform needs a test build (`export-smoke.mjs`). A platform you already built or released needs none. A failed test build stops the upload until a later build works. Test builds use the debug key, never your upload key.
- **A check could not be made?** The refused upload shows a command to run in your own terminal. It covers that build and track for 24 hours, and the upload still needs its own approval. For a Unity game it works on the `internal` track only.
- **Before a Play upload,** `local-launch-smoke.mjs` must launch the packaged build. The `closed`, `open` and `production` tracks also need your check on a real device. Without them, `store-deploy.mjs` refuses. It cannot stop a manual upload in the console.
- **Machine setup:** `node .playdreams/scripts/android-doctor.mjs --fix`. It also reports Ruby, Bundler and fastlane.

## Unity builds

`node .playdreams/scripts/unity-build.mjs --project <dir> --target android-aab|android-apk|windows --out <new folder>` builds from the command line. It needs a build profile for the platform (in Unity: File > Build Profiles) and works in a copy, so your project folder stays as it is. Only saved changes are built.

- **It can't sign for Google Play yet,** and a project with its own keystore doesn't build this way. Build that `.aab` in the editor and hand it to the store step.
- **iOS and web are not covered.** Make those builds in the editor.

## Phaser and three.js games

**A finished prototype can go to a web page, to an app on your phone, and into a signed file for Google Play. These games also ship to iOS.** Ask Codex ("put my game online", "make an Android app of it") and it runs the commands below. They work on a copy. `<id>` is your game's folder name in `prototypes/`.

To put it on the web, follow the four steps in [Web release](#web-release-phaser-and-threejs) above. For Android, go on here.

### What you need for Android

| Install once | Why |
|---|---|
| Node 24 (Node 22 for Capacitor 8) | Runs the tools |
| Android Studio 2026.1.4 or newer | Brings Java 21 and the Android SDK (the parts that make apps) |
| An Android phone and a USB cable | You need to see your game on a real one |

Capacitor is the tool that puts a web game in an app. New games get version 9, for phones with Android 8 or newer. Add `--capacitor 8` to `init` if you must support Android 7.

The build also needs two exact parts from Android Studio's SDK Manager: **Android 37 and Build Tools 36.0.0** (for Capacitor 8: Android 36 and Build Tools 35.0.0).

`node .playdreams/scripts/capacitor-doctor.mjs` tells you what is missing, and changes nothing. Be online for the first `release`: it downloads Google's bundletool (about 32 MB).

### Try it on your phone

```
node .playdreams/scripts/mobile-release.mjs init  --id <id> --app-id com.yourstudio.yourgame --name "Your Game"
node .playdreams/scripts/mobile-release.mjs debug --id <id> --install
```

**Choose the app ID with care.** It is your app's permanent name in the store and can never change after you publish. On the phone, turn on Developer options and USB debugging, connect the cable and accept the question on its screen.

To see each change at once while you work, use `mobile-release.mjs run --id <id> --live`, and press Ctrl+C to stop. That app only works while the command runs, and pause, sound and the Back button are not right in it. Afterwards, put the normal app back with `debug --install`.

**Pause, resume and Back.** Sound stops when the player leaves the app, but your game goes on. Ask Codex to add the `playdreams:pause`, `playdreams:resume` and `playdreams:back` listeners, so that the game stops, saves and closes its menus.

**Full screen.** A new app hides the status bar and the navigation buttons; a swipe from the edge shows them for a moment. To switch this off, set `"hidden": false` in `release/<id>/mobile/capacitor.config.json` and build again. Keep buttons and scores inside the safe area (`env(safe-area-inset-top)` and its three siblings in CSS), because of the camera cut-out. The starter games already do. **An app you made before version 1.222.0 stays as it was.** To switch it, ask Codex to set `"hidden": true` there and to add the swipe setting in `MainActivity.java` and the black background in `styles.xml` that new projects get. Without the swipe setting, the bars stay after the first swipe.

### Make the file for Google Play

First [make your upload key](#your-upload-key). Then:

1. **Make the file:** `node .playdreams/scripts/mobile-release.mjs release --id <id>`. It makes one signed AAB (the file type Google Play takes) in `release/<id>/builds/android-<version code>/` and checks it: your key, no known secret, no debugging, no live-run settings, no unencrypted http. A finding is a warning, and the store folder in step 4 is then not ready.

   **Look at the version code before your first upload.** Google Play accepts only rising codes. This one comes from the clock (about 30 million), so you can never go back to 1, 2, 3 once you publish. If the app is already in the store, add `--last-version-code <the highest code it has used>`.
2. **Start that very file on your phone.** `release` prints the command (`local-launch-smoke.mjs`).
3. **Fill in the store page.** Ask Codex to write the texts in `release/<id>/fastlane/metadata/android/en-US/`. You need a title, a short and a full description, an icon (512x512), a feature graphic (1024x500) and 2 to 8 real screenshots from a phone.
4. **Make the upload folder.** `release` prints this command too (`store-deploy.mjs bundle`). The result is `release/<id>/store-bundle/play-new/`. Upload only if it says `"readyToUpload": true`. If not, `CHECKLIST.md` in that folder says what is missing. Each run empties the folder and moves your own files to a `-kept-` folder next to it.
5. **Upload it yourself** in the [Play Console](https://play.google.com/console): create the app, open **Testing > Internal testing**, create a release and choose the file in the folder's `binary/`. Copy the texts from `COPY-PASTE.md`. Google also asks you for the content rating, the Data safety form and a privacy policy.

**You upload these games yourself;** no harness command does, and Codex does not do it in your browser. **For an update,** raise `version` in `release/<id>/release.json`, which players see. Then repeat the steps with `--release update` in step 4. **Commit `release/<id>/release.json` after every release:** it remembers the newest version code. Only the newest three releases stay in `builds/`, so keep your own copy of a file you uploaded.

### When a check fails

Nothing is uploaded. The file is kept with a warning, and the store folder says it is not ready. The message names the reason. Fix the cause and run the same command again.

| It says | Do this |
|---|---|
| Something about Node, Java or the Android SDK | Run `capacitor-doctor.mjs`. It names the fix |
| `STOPPED: a password or key is inside` | Ask Codex to take the key out of the game's code. Everybody can read what is in an app. If that build was ever shared, replace the key. See [What can stop a build](#what-can-stop-a-build) |
| The phone has the app signed with another key, or a newer one | The harness never removes an app by itself. Uninstall it on the phone if you can lose its saved games, then run the command again |
| The game will not find a `.gz` file | Android unpacks such files and changes their names. Ask Codex to use the file uncompressed |
| `playdreams.gradle` was changed | The build follows your copy. To get the harness's copy back, put your own settings in `build.gradle`, delete `playdreams.gradle` and run the command again |
| The upload key does not open | Check the three values on the Keys page |
| Exit code 2, or "could not be checked" | It is **not** a pass. Usually no phone is connected or a tool is missing |
| The launch test says the screen is blank | Look at the last screenshot. If it shows an error page or nothing, the game did not run. If your game is plainly there with little on screen, ask Codex to lower the limit for this app: `"launchSmoke": { "minEdgeDensity": { "<your app ID>": 0.01 } }` in `.playdreams/config.json`, just below the `edges` score the test printed. The default is 0.015, the lowest 0.006. An error page scores about 0.014, so look first |
| `release apps from a bundle are not checked here` | Only if you run Gradle by hand. Install the finished file with `local-launch-smoke.mjs` instead of that set |
| The key's password is too short | It needs at least 8 characters. In your own terminal, run `keytool -storepasswd -keystore <file>` with the full path of your `.jks` file. **Then put the new password on the Keys page and in your password manager**, or the key no longer opens |
| The bundle stops with `folder_refused` | The folder you chose with `--out` holds other files. Choose an empty one, or leave `--out` away |
| `readyToUpload` is `false` | Open `CHECKLIST.md`. If you made the file again, run the phone test again too: each check counts for one exact file |

### Your upload key

Only you make this key and know its password. Never paste the password into a chat, and never write it in a command.

1. Make a folder outside the project, for example `C:\Users\you\keys`.
2. In your own terminal, run the line below. `keytool` is in the `bin` folder of your JDK, for example `C:\Program Files\Android\Android Studio\jbr\bin`. It asks for a new password twice: use a long one from a password manager, at least 8 characters.
   `keytool -genkeypair -keystore C:\Users\you\keys\mygame-upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000`
3. Back it up now, before the first release: the `.jks` file in two places that are not this computer, and the password in your password manager. Do not keep the password next to the file.
4. On the Keys page (`$playdreams-keys`, **Engine > Android**) set `GODOT_ANDROID_KEYSTORE_RELEASE_PATH` to the file, `_USER` to `upload` and `_PASSWORD` to the password. They are saved in `.env`, which git ignores. The names say Godot, but every engine uses them.
5. Run `capacitor-doctor.mjs --id <id> --release`. It says "the upload key opens" when all three are right.

If you ever lose the key, the owner of the Play account can ask for a new upload key in the Play Console, as long as the app uses Play App Signing.

### Move from Capacitor 8 to 9

Commit your work first. Then, with Node 24, run `node .playdreams/scripts/mobile-release.mjs upgrade --id <id> --to 9`. It ends with a checked test app, commits nothing, and prints how to go back if it stops halfway. **Players with Android 7 get no more updates after this.**

### If you already have a Capacitor app

The harness does not take it over. Leave the old project where it is, and run `init` with **the same app ID** and `--last-version-code <the highest code in your Play Console>`. Sign with the upload key the app already uses. Copy your own Android changes and plugins across by hand, and test the result as an update over the published app.

### What is not there, and what is not tested

- **iPhone and iPad:** Capacitor makes the iOS app too, on a Mac or a service such as GitHub Actions. The harness has no command for it.
- **Not yet tested on a real phone,** only on emulators. Test on your own phone before you publish.
- **No file from this lane has been uploaded to Google Play yet.** Start with the internal test track.
- **Closed and open testing** also need your own check on a real phone, recorded with `release-attest.mjs human-device`. **Production:** the harness never calls such a folder ready. Going to production is your decision, in the Play Console.
- **Ads and purchases** are not included. **Android's backup** of a player's saves is on, as Android does by default.

## iOS build (Godot)

A signed `.ipa` needs macOS and Xcode, so neither Godot nor the harness can build one on Windows or Linux. Instead, the harness writes GitHub Actions workflows that you own and run:

- TestFlight build: `node .playdreams/scripts/ios-ci-init.mjs --godot-version <your Godot version>`
- App Store listing push: `node .playdreams/scripts/ios-ci-init.mjs --workflow listing`

**Is your workflow from before version 1.222.1?** It still stops the build when a check finds something. The update shows the lines to change, once. Change them yourself.

Both print the `gh secret set` commands for you to run. The script never sees a credential value. A successful TestFlight upload does not prove the build works.

## The store pipeline

This is for Godot and Unity games. For a Phaser or three.js game only `validate` and `bundle` apply. The command is `node .playdreams/scripts/store-deploy.mjs <command> --store play|apple --project <game>`. It outputs JSON. When something is missing it says so (`ruby_missing`, `fastlane_missing`, `credentials_missing`), and it never reports a false success. A normal release:

1. **`plan`:** names the build you mean and the `upload` command that would ship it. It uploads nothing.
2. **`preflight`:** reports which tiers this machine can use.
3. **`init`** (once per project): scaffolds `fastlane/` and a pinned `Gemfile`. Run `bundle install` once and commit `Gemfile.lock`.
4. **Dani writes the listing and makes the images** (see below).
5. **`validate --release new|update`:** the checklist gate. Exit 0 means ready. Exit 1 lists each blocker with its fix.
6. **`bundle`:** builds `store-bundle/<store>-<flow>/`.
7. **`upload`:** after you approve.

A default run stops at `validate`. Shipping always needs your approval, for a first submission and for every update.

### Three tiers

| Tier | How it works | Needs |
|---|---|---|
| **1. API** | Headless fastlane upload (`supply` for Play, `deliver` for Apple) | Ruby, Bundler, fastlane, an API credential |
| **2. Browser-assisted** | Codex drives the store console in your browser, if your Codex has a browser tool | A browser tool, signed in to the console |
| **3. Manual** | You upload the bundle folder yourself, following its checklist | Nothing |

`preflight` recommends Tier 1 when credentials are present and Tier 2 otherwise. **For a Phaser or three.js game only Tier 3 exists, for Google Play.** **You supervise Tier 2:** Codex pastes only text and images from the bundle, never clicks the final Submit or Publish, and stops if a page is not what it expects. The Tier 3 folder holds `binary/`, one file per listing field plus `COPY-PASTE.md` (in console order, with character counts), `images/`, `CHECKLIST.md` and `bundle-report.json`.

### Tier 1 credentials

```
# Google Play: a service-account JSON with access granted in the Play Console
GOOGLE_PLAY_SERVICE_ACCOUNT_JSON=<path to the json>
GOOGLE_PLAY_PACKAGE_NAME=<your package id>

# Apple: an App Store Connect API key (it skips the Apple ID 2FA prompt)
APPLE_ASC_KEY_ID=...
APPLE_ASC_ISSUER_ID=...
APPLE_ASC_KEY_P8=<path to the .p8>
APPLE_APP_BUNDLE_ID=<your bundle id>
```

These variables hold paths to the key files, never their contents. Keep the `.p8` and the JSON outside the repo, and set the variables on the Keys page (**App stores**). Account keys can live in a shared publisher file ([Setup](setup.md)). `store-deploy` gives fastlane only the keys it needs.

### Approvals

- **You approve every upload.** The first `upload` stops with `approval_required` and a manifest id. Run `node .playdreams/scripts/store-deploy.mjs approve --manifest <id>` in your own terminal and confirm there. Then run the same command again. If the track, binary, listing or rollout changes, you approve again.
- **An exception covers only the checks it names.** A check that ran and failed needs its own name, such as `launchSmoke:failed`. Exceptions from before version 1.222.1 no longer count: approve them again.
- **Only the approved file is sent.** The harness sends a private copy and deletes it afterwards, so it needs free disk space for one more copy of the app.
- **A Fastfile from version 1.217.0 or older is refused** (`outdated_fastfile`). Move it away, run `store-deploy.mjs init --store play` (or `--store apple`) and copy your own changes into the new one. `init` writes the lanes of one store and skips a file that exists. If you use both stores, bring the other store's lanes back by hand and upload with `store-deploy.mjs upload`, which needs no Fastfile.
- **App Store review is a step of its own.** `--testflight` only sends a build to TestFlight and can't be combined with `--submit` or `--publish-metadata`. To submit a build that is already in App Store Connect, name it: `--submit --version-code <build number>`. The harness can't check that build, and the approval says so.
- **Without `--rollout`, a Google Play upload goes to everyone on that track,** and the approval says so. A Google Play app that only accepts draft releases gets its first builds in the Play Console.
- **`upload` uses only its own options** and the key that the approval names. Your Fastfile, Appfile, Supplyfile, Deliverfile, fastlane `.env` files and fastlane variables are not used.
- **A lane runs your own Fastfile.** It makes the same checks and sends the same copy as `upload`. The approval covers the app, the file and the options it names; your Fastfile and fastlane settings decide the rest. Before you approve, the lane names the settings that can change what is sent. The lanes that `init` writes set an App Store version to manual release and turn a phased release off.
- **In GitHub Actions, a lane skips this approval and the checks.** It sends the file that the workflow built. Check that build and your fastlane settings before you approve the run.
- **A mistyped option stops the command** (`bad_option`), and so does an odd track name (`bad_track`).
- **A promotion says where it takes the build from.** That is the last track the harness recorded, else internal. Name another with `--from-track <track>`.
- **Keep the exact file you uploaded until it is promoted.** Moving a build to a later track (`--version-code N`) checks that file again. If the harness can't tell which build is in the store, it stops. If you uploaded the build by hand, it names the file it checked: make sure that it is the right one before you approve.
- **Release updates in stages:** on Play, start with 10 percent (`--rollout 0.1`). On Apple, choose the 7-day phased release in App Store Connect; the harness doesn't turn it on.
- **If fastlane dies mid-push,** the run reports `outcome_unknown`. Run `store-deploy.mjs reconcile --manifest <id>` before you retry.

### Sending an iPhone app from Windows or Linux

**A Mac or your own GitHub run (`ios-ci-init.mjs`) is recommended.** PlayDreams never tested a real upload from Windows or Linux. Before you approve, the harness says what is missing. You need:

- **`AppStoreInfo.plist` next to the `.ipa`.** The Mac build makes it: `fastlane gym --generate_appstore_info`, or `generateAppStoreInformation` set to true in the export options.
- **Apple's Transporter**, installed from Apple. If it isn't in `C:\Program Files (x86)\itms`, set `FASTLANE_ITUNES_TRANSPORTER_PATH` to its folder.
- **fastlane 2.230.0 or newer.** Change the version in the `Gemfile` that `init` writes (2.227.0) and run `bundle install`.

**If the upload hangs on Windows:** press Ctrl+C, look in App Store Connect whether the build arrived, then run `reconcile`.

**Your Apple keys:** on Windows, fastlane can delete the folder `.appstoreconnect/private_keys` in your home folder. `upload` and the lanes that `init` writes protect it. With an edited or older Fastfile, or a newer fastlane, back that folder up first; the harness warns you. If the computer stops in the middle of an upload, a copy of the key stays in the project's `.playdreams/var/tmp` until the next upload or `reconcile`. On a shared computer, others who can change the project folder could read it.

### The listing is opt-in

A binary upload never touches your store listing. Play listing text and images apply to the whole app, not to one track. To push the listing, say so explicitly: `node .playdreams/scripts/store-deploy.mjs upload --store play --release update --publish-metadata`. Every push is first recorded in `.playdreams/var/release/publish-ledger.jsonl`. To push release notes only, use `--release-notes-only --version-code N`.

## Dani: listing and images

Dani writes the text and makes the images, and you review them. `validate` is the only hard check.

- **`store-listing-authoring`** writes the listing for each locale into `fastlane/metadata/`. Every claim must trace back to your GDD, and `validate` blocks any feature bullet it cannot match. Dani skips this for a web-only project.
- **`store-image-production`** makes the phone screenshots (real engine renders at exact store sizes, strongest shot first), the app icon and the Play feature graphic. Screenshots are Godot-only for now. With another engine, put device captures into the fastlane tree yourself. Icon and feature graphic generation costs money and goes through the normal cost gate.

Store specs: `.playdreams/store-specs/play.json` and `apple.json`.

**iOS screenshots must be genuine.** Apple rejects images that do not represent the app. Capture them on a device or the iOS Simulator at the exact device size (sRGB, no alpha, no marketing frames in the main slots). A desktop render at the right size passes `validate` but may fail App Review.

## First submission and updates

A first submission is mostly manual and happens once per app. Updates are largely automated.

- **Google Play, once:** the $25 developer account, the app record, Play App Signing, the upload keystore, Data Safety, content rating, pricing, the service account and the first AAB upload.
- **Apple, once:** the $99/year developer program, agreements, tax and banking, the bundle ID, the app record, App Privacy labels (the API cannot set them), and a Mac to build on.
- **After that:** Play updates can run end to end through a staged rollout. Apple updates always go through human App Review. The harness submits and reports status, and never assumes the update is live.

Apple's first-time "Information Needed" reply is standard for a new developer. Dani can draft your answer, but you send it.

**Machine setup for Tier 1:** install Ruby, Bundler and fastlane once. Pin Ruby with `.ruby-version`, and run fastlane through `bundle exec fastlane` (`store-deploy.mjs` does this when there is a `Gemfile`). Ruby is fussy on Windows, so a Linux CI runner is a steadier place for Android uploads.
