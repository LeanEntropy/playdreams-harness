<!-- on-demand: Jen's verified mobile game UI resources — free UI kits, icon sets and fonts with their licences, reference galleries of game UI, official platform and engine guidelines, and free tools (contrast, colour-blindness, device simulators, packers). Read when sourcing UI art, picking a font or icon set, looking for references, or citing a guideline. -->
# Mobile Game UI (Jen) — resources

Third file of the mobile pack (index: `_mobile-ui.md`). Every URL was fetched and every licence
read **on the licence or asset page itself** on 2026-10-18. Non-commercial (NC) material is
excluded. Licences change: re-open the page before shipping an asset and record the source in the
asset mapping (`art-direction.json` `assetMapping`).

**Licence key.** CC0 / public domain: no conditions. MIT, ISC, Apache-2.0: keep the licence notice
when you redistribute the files (in-game credit not required). OFL-1.1: free to embed in a game;
do not sell the font file alone. **CC BY: credit the author in-game** (settings → credits).
**CC BY-SA: credit, and derivatives must stay under CC BY-SA** — avoid for shipped art.

Art-source rule still applies (`_art-direction.md` § Art Source Selection): these are the
**asset-bank / web CC0** paths; the CC0 packs below are usually already in the CC0 Assets Library — search there first.

## A. UI kits (buttons, panels, bars, 9-slice)

| Resource | URL | Licence | Use for |
|---|---|---|---|
| UI Pack | https://kenney.nl/assets/ui-pack | CC0 (https://kenney.nl/support) | Buttons, panels, sliders; the base 9-slice kit |
| UI Pack — RPG Expansion | https://kenney.nl/assets/ui-pack-rpg-expansion | CC0 | Framed menus, bars |
| Game Icons | https://kenney.nl/assets/game-icons | CC0 | Generic HUD and menu glyphs |
| Input Prompts | https://kenney.nl/assets/input-prompts | CC0 | Touch-gesture and control hints for tutorials |
| Board Game Icons | https://kenney.nl/assets/board-game-icons | CC0 | Cards, dice, tokens — puzzle and board games |
| Fantasy UI Borders | https://kenney-assets.itch.io/fantasy-ui-borders | CC0 1.0 | 9-slice windows and dialogs |
| Pixel UI Pack (750) | https://opengameart.org/content/pixel-ui-pack-750-assets | CC0 | Pixel-art UI |
| UI Buttons/Panels for Unity (SandmanZA) | https://opengameart.org/content/ui-buttonspanels-for-unity | CC0 | Scalable buttons and panels per colour |
| Mobile game UI elements pack 1 (mastorak) | https://mastorak.itch.io/mobile-game-ui-elements-pack-1 | Custom: "free or commercial projects. No credit is required." | Mobile-styled UI sprites |
| UI Buttons (DaunGames) | https://daungames.itch.io/ui-buttons | CC0 | Button sprites |
| Golden UI (Buch) | https://opengameart.org/content/golden-ui-bigger-than-ever-edition | **CC BY-SA 3.0** — credit + share-alike | Reference or prototype only |

## B. Icon sets

| Resource | URL (licence page) | Licence | Use for |
|---|---|---|---|
| Google Material Symbols | https://developers.google.com/fonts/docs/material_symbols | Apache-2.0 | Settings, close, sound, shop glyphs |
| Lucide | https://github.com/lucide-icons/lucide (LICENSE) | ISC | Clean line icons |
| Tabler Icons | https://github.com/tabler/tabler-icons (LICENSE) | MIT | Large line set |
| Phosphor | https://github.com/phosphor-icons/core (LICENSE) | MIT | Multi-weight icons (fill weight suits casual UI) |
| Iconoir | https://github.com/iconoir-icons/iconoir (LICENSE) | MIT | Line icons |
| Pixelarticons | https://github.com/halfmage/pixelarticons (LICENSE) | MIT | Pixel UI icons |
| game-icons.net | https://game-icons.net/about.html | **CC BY 3.0 — credit each author** | Items, skills, fantasy icons |
| Font Awesome Free | https://github.com/FortAwesome/Font-Awesome/blob/6.x/LICENSE.txt | Icons **CC BY 4.0 — credit** | General glyphs (prefer an MIT set) |

Line icons read thin on busy game art: thicken strokes or use a filled weight, put them on a plate,
and check them at final size (`jen-zoom.mjs`).

## C. Fonts

Licences read from each family's `METADATA.pb` in https://github.com/google/fonts (the fonts.google.com
pages render client-side).

| Font | Repo path | Licence | Scripts | Use for |
|---|---|---|---|---|
| Baloo 2 | `ofl/baloo2` | OFL | Latin, Vietnamese, Devanagari | Rounded display + UI |
| Fredoka | `ofl/fredoka` | OFL | Latin, Hebrew | Friendly rounded UI |
| Lilita One | `ofl/lilitaone` | OFL | Latin | Chunky casual titles |
| Titan One | `ofl/titanone` | OFL | Latin | Chunky headings |
| Bangers | `ofl/bangers` | OFL | Latin, Vietnamese | Comic callouts |
| Luckiest Guy | `apache/luckiestguy` | Apache-2.0 | Latin | Display headings |
| Nunito | `ofl/nunito` | OFL | Latin, Cyrillic, Vietnamese | Readable rounded body |
| Noto Sans | `ofl/notosans` | OFL | Latin, Cyrillic, Greek, Devanagari | Fallback body |
| Noto Sans Arabic / SC / JP / KR | `ofl/notosansarabic`, `ofl/notosanssc`, `ofl/notosansjp`, `ofl/notosanskr` | OFL | Arabic, Simplified Chinese, Japanese, Korean | Localisation fallbacks |
| Pixel Fonts | https://kenney.nl/assets/kenney-fonts | CC0 | Latin | Pixel-art games |

Display faces lack Cyrillic, Greek and CJK: pair each with a Noto fallback for every target locale.

## D. Reference galleries — study only

Screenshots belong to their publishers: study layout and hierarchy, never trace or ship them.

| Gallery | URL | What it offers for mobile F2P |
|---|---|---|
| Interface In Game | https://interfaceingame.com/screenshots/ | Free, no sign-in. **Mobile platform filter (~1,650 screens of ~16k)**; element filters incl. Lobby, Store, Level selection, Progress, Tutorial, Game over, Settings; genre filters (Puzzle, Card Game, Simulation). No F2P/monetisation tag; counts are per filter, not per combination. |
| Game UI Database | https://www.gameuidatabase.com/ | Free; 55k+ screens, filters by screen type, HUD element, colour, with colour-blind/greyscale visualisers. Mostly PC/console; a mobile filter **could not be confirmed** (the site refused automated fetches). Viewer is desktop-only. |
| Mobbin | https://mobbin.com/ | App (not game) UI: onboarding, paywalls, settings patterns. Free tier limited; paid tiers. |

Best mobile F2P reference is still the live top-grossing games of the genre: capture their lobby,
HUD, results, shop and offer screens at one aspect and annotate hierarchy, not style.

## E. Official guidelines

| Topic | URL |
|---|---|
| Apple HIG — Designing for games | https://developer.apple.com/design/human-interface-guidelines/designing-for-games |
| Apple HIG — Layout · Typography · Accessibility | https://developer.apple.com/design/human-interface-guidelines/layout · `/typography` · `/accessibility` |
| Apple App Review Guidelines (3.1.1 IAP, odds, restore; 2.5.18 ads) | https://developer.apple.com/app-store/review/guidelines/ |
| Android touch target 48 dp / 8 dp | https://support.google.com/accessibility/android/answer/7101858 |
| Material 3 accessible design | https://m3.material.io/foundations/accessible-design/overview |
| Android edge-to-edge (design) | https://developer.android.com/design/ui/mobile/guides/layout-and-content/edge-to-edge |
| Android edge-to-edge (views) · display cutouts | https://developer.android.com/develop/ui/views/layout/edge-to-edge · https://developer.android.com/develop/ui/views/layout/display-cutout |
| Android gesture navigation | https://developer.android.com/develop/ui/views/touch-and-input/gestures/gesturenav |
| Android window size classes | https://developer.android.com/develop/ui/compose/layouts/adaptive/use-window-size-classes |
| Android 16 behaviour changes (large-screen rule, game exemption) | https://developer.android.com/about/versions/16/behavior-changes-16 |
| Android adaptive app quality | https://developer.android.com/docs/quality-guidelines/large-screen-app-quality |
| Google Play payments (odds, price match) · ads policy | https://support.google.com/googleplay/android-developer/answer/9858738 · `/answer/9857753` |
| Unity — UI for multiple resolutions · CanvasScaler | https://docs.unity3d.com/Packages/com.unity.ugui@2.0/manual/HOWTO-UIMultiResolution.html · `.../script-CanvasScaler.html` |
| Unity — `Screen.safeArea` · `Screen.cutouts` | https://docs.unity3d.com/ScriptReference/Screen-safeArea.html · `.../Screen-cutouts.html` |
| Unity — UI optimisation tips | https://unity.com/how-to/unity-ui-optimization-tips |
| Godot — Multiple resolutions | https://docs.godotengine.org/en/stable/tutorials/rendering/multiple_resolutions.html |
| Godot — `DisplayServer` (safe area, cutouts) · `NinePatchRect` · GUI skinning | https://docs.godotengine.org/en/stable/classes/class_displayserver.html · `.../class_ninepatchrect.html` · `.../tutorials/ui/gui_skinning.html` |
| CSS `env()` safe-area insets · `viewport-fit=cover` | https://developer.mozilla.org/en-US/docs/Web/CSS/env · https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/viewport |
| WCAG 2.2 (contrast 1.4.3, non-text 1.4.11, target size 2.5.8) | https://www.w3.org/TR/WCAG22/ · https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html |
| Text expansion in translation (IBM table) | https://www.w3.org/International/articles/article-text-size.en.html |
| Game Accessibility Guidelines | https://gameaccessibilityguidelines.com/ |
| Xbox Accessibility Guidelines (text size, colour) | https://learn.microsoft.com/en-us/gaming/accessibility/guidelines |
| How people hold phones (Hoober 2013 · 2017) | https://www.uxmatters.com/mt/archives/2013/02/how-do-users-really-hold-mobile-devices.php · https://www.uxmatters.com/mt/archives/2017/03/design-for-fingers-touch-and-people-part-1.php |
| iPhone point sizes and safe-area insets | https://www.useyourloaf.com/blog/iphone-16-screen-sizes/ · https://useyourloaf.com/blog/iphone-17-screen-sizes/ |

## F. Tools

| Tool | URL | Licence / terms | Use for |
|---|---|---|---|
| `mobile-ui-check.mjs` | in-tree | — | Touch, spacing, text, contrast, safe bands, aspect coverage (`_mobile-ui.md` §0) |
| WebAIM Contrast Checker | https://webaim.org/resources/contrastchecker/ | Free web tool | Ad-hoc pairs, incl. UI-component (3:1) check |
| Chrome DevTools — Emulate vision deficiencies | https://developer.chrome.com/docs/devtools/accessibility/reference | Free | Web builds and the `ui-preview.html` page |
| Coblis colour-blindness simulator | https://www.color-blindness.com/coblis-color-blindness-simulator/ | Simulation code is **non-commercial** — internal review of a capture only, never ship its output | Captures from Godot/Unity |
| Unity Device Simulator | https://docs.unity3d.com/Packages/com.unity.device-simulator@3.0/manual/index.html | Unity package | Safe areas, notches, rotation in the editor (layout only, not performance) |
| Android emulator display-cutout simulation | https://developer.android.com/develop/ui/views/layout/display-cutout | Free | Cutout testing; the adb overlay commands are in `_godot-responsive-layout.md` |
| Free Texture Packer | https://github.com/odrick/free-tex-packer | MIT | UI atlases for web/Phaser |

**Paid — reference only:** Simple Vector UI Pack (https://playpug.itch.io/simple-vector-ui-pack,
CC0 but paid for the full set); Mobbin paid tiers.

**Excluded after checking:** Remix Icon (custom licence; commercial use not explicit); packs whose
licence page could not be read (several OpenGameArt and itch.io GUI sets); Android "games on large
screens" pages (404 — the Android 16 rule above replaces them).
