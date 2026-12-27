---
name: web-release
description: Turn a finished Phaser/three.js game into a web folder, an Android test app or a signed Google Play AAB. Use when asked to publish, share a build, test on a phone or upgrade Capacitor. Never while prototyping.
---

# Web release

A lane of its own beside the prototype. It works on a copy of the game: the prototype, its `dist/` and
its dev server stay as they are. Plain-language guide for the user: `docs/publishing.md`.

## What only the owner does

Say so and stop. Never work around these.

- **The upload key.** They create it, back it up and type its password on the Keys page. Never make one
  for them, never ask for the password, never put it in a chat, a file or a command.
- **The app ID.** It can never change once published. Ask for it; do not invent one.
- **A password or key inside the game.** It is the one finding that stops a build. Take it out of the game.
  Only the owner can go on anyway, with the `!` line the message shows. Never type it for them.
- **Everything in the Play Console:** the account, the forms, the upload, every release. No harness
  command uploads a JS game, and none should be made to.

## A web build

```bash
node .playdreams/scripts/web-release.mjs init  --id <id>     # once; --source <folder> if not prototypes/<id>
node .playdreams/scripts/web-release.mjs build --id <id>     # a new folder in release/<id>/builds/
node .playdreams/scripts/web-release.mjs smoke --id <id>     # plays that folder in a browser
node .playdreams/scripts/web-release.mjs verify --id <id>    # just before the upload
```

What `build` finds (too big, type errors, source maps) is a warning, and `verify` then refuses the folder.

Any static host will do. It must send `index.html` and `sw.js` with `Cache-Control: no-cache`, or
players keep an old version.

## An Android app

```bash
node .playdreams/scripts/capacitor-doctor.mjs                                     # is this computer ready?
node .playdreams/scripts/mobile-release.mjs init  --id <id> --app-id <app id> --name "<name>"
node .playdreams/scripts/mobile-release.mjs debug --id <id> --install             # a test app on a USB phone
node .playdreams/scripts/mobile-release.mjs run   --id <id> --live                # optional: live changes
```

New projects get Capacitor 9, which needs Node 24 (`fnm exec --using 24 node ...`) and Android 8 or
newer on the phone. `--capacitor 8` needs Node 22 and supports Android 7. Both need Java 21.

**Three small listeners make the game behave as an app.** Offer them; the game is the user's code:

```js
window.addEventListener("playdreams:pause", () => { running = false; save(); });
window.addEventListener("playdreams:resume", () => { clock.getDelta(); running = true; });
window.addEventListener("playdreams:back", (e) => { if (menuOpen) { e.preventDefault(); closeMenu(); } });
```

A three.js loop needs the first two, because it is the game's own. Reading the clock once on resume
drops the time spent away. Without the third, Back sends the app to the background.

**Full screen is on in a new app.** The switch is `plugins.SystemBars.hidden` in `release/<id>/mobile/capacitor.config.json`.
HUD and buttons must keep to `env(safe-area-inset-*)`, with `viewport-fit=cover` in the page. An older
project is never changed by itself: if the user wants it, set `hidden` to `true` and run
`fullScreenActivity` on its `MainActivity.java` and `blackBackground` on its `styles.xml`
(`lib/mobile-fullscreen.mjs`).

## The Google Play file

1. `capacitor-doctor.mjs --id <id> --release` says whether the key opens.
2. `mobile-release.mjs release --id <id>` makes `release/<id>/builds/android-<code>/` with a signed AAB.
   What its checks find is a warning, and the file is kept: tell the user, fix the cause and run again,
   because the store step refuses such a file. Tell them the version code of the first release, too.
   Never edit or re-sign the file; every later step knows it by its hash. The bundle must hold one
   module, `base`.
3. `local-launch-smoke.mjs --artifact <aab>` starts that very file on a phone. Exit 2 means it was not
   tested, not that it passed. A very sparse scene can fail as "blank" (the bare three.js starter does). Show
   the user the last screenshot. Only when they say that the game is plainly in it, set the limit for this
   app alone, just below its `edges` score, in `.playdreams/config.json`:
   `"launchSmoke": { "minEdgeDensity": { "<app ID>": 0.01 } }` (0.006 at the least). The default 0.015 is
   what refuses a "Webpage not available" page (0.0139): never lower it on your own.
4. Write the listing in `release/<id>/fastlane/metadata/android/en-US/`: `title.txt` (30),
   `short_description.txt` (80), `full_description.txt` (4000), and in `images/`: `icon.png` 512x512,
   `featureGraphic.png` 1024x500 without transparency, `phoneScreenshots/` with 2 to 8 real screenshots.
5. Run the `store-deploy.mjs bundle` command that `release` printed. It ends with exit 0 even when
   something is missing, so read `readyToUpload` in its output. Only `true` is ready. `movedAside` names
   files of the user that were in the way: tell them where those are.
6. Hand over `release/<id>/store-bundle/play-new/` with its `CHECKLIST.md`. The owner uploads: do not
   offer to do it in their browser.

The harness can approve a JS game for the internal test track only after steps 2 to 5. `closed` and
`open` also need a person's check on a real phone (`release-attest.mjs human-device`, run by that
person). For `production` JS games cannot produce the evidence yet, so the bundle is never "ready".

## Capacitor 8 to 9

`mobile-release.mjs upgrade --id <id> --to 9`, under Node 24, with everything committed. It ends with a
checked debug build and commits nothing. Tell the user first: players with Android 7 get no more
updates. In Android Studio, a Capacitor 9 project needs version 2026.1.4 or newer.

## Good to know

- `npm audit` in `mobile/` can report high findings from `plist`, through `@capacitor/cli`. That is a
  build tool and is not in the app. `npm audit --omit=dev` shows what is.
- Commit `release/<id>/release.json` and `release/<id>/mobile/`, and `release.json` again after every
  release: it holds the newest version code. `builds/` and `store-bundle/` are ignored.
- **iOS:** through Capacitor, on a Mac or a service such as GitHub Actions. There is no harness command for it.
- Ads and purchases are not included.
