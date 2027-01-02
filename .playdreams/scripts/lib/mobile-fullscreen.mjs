// Full screen for the Android app of a JS game. Capacitor itself hides the bars (SystemBars.hidden in
// mobile/capacitor.config.json, which is also the switch). What it cannot say is how they come back:
// Android's defaults bring them back for good after a swipe, and up to Android 11 at the first touch.
// So `init` adds one call to the project's MainActivity. It does nothing while the bars are shown.
// An older WebView (below 140) keeps the game out of the strip beside a camera cut-out, and Capacitor paints
// that strip in the window's background: white on a phone with the light theme. `init` makes it black.
import { ReleaseConfigError } from "./js-release-config.mjs";

const CALL = `// Full screen: bars that a swipe brings in leave again by themselves. The switch for full screen
        // is SystemBars.hidden in capacitor.config.json.
        androidx.core.view.WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
            .setSystemBarsBehavior(androidx.core.view.WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);`;

/** Where Capacitor puts the activity, inside mobile/. */
export const activityFile = (appId) =>
  `android/app/src/main/java/${appId.replaceAll(".", "/")}/MainActivity.java`;

/** The project's themes, inside mobile/. */
export const STYLES_FILE = "android/app/src/main/res/values/styles.xml";

/** styles.xml with a black window behind the running game. The splash screen has its own theme. */
export function blackBackground(xml) {
  const theme = /(<style\s+name="AppTheme\.NoActionBar"[^>]*>)([\s\S]*?)<\/style>/;
  const found = theme.exec(xml);
  if (!found)
    throw new ReleaseConfigError(
      "styles.xml does not look like the one Capacitor makes, so it was not changed",
    );
  if (found[2].includes("android:windowBackground")) return xml;
  const item = '<item name="android:windowBackground">@android:color/black</item>';
  return xml.replace(found[1], (open) => `${open}\n        ${item}`);
}

/** MainActivity.java with the call in it. Capacitor 8 makes an empty class, 9 one with onCreate. */
export function fullScreenActivity(java) {
  if (java.includes("setSystemBarsBehavior")) return java;
  const empty = /(class MainActivity extends BridgeActivity\s*\{)\s*\}/;
  if (empty.test(java))
    return java.replace(
      empty,
      (_, open) => `${open}

    @Override
    protected void onCreate(android.os.Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ${CALL}
    }
}`,
    );
  const created = /super\.onCreate\(\w+\);/;
  if (!created.test(java))
    throw new ReleaseConfigError(
      "MainActivity.java does not look like the one Capacitor makes, so it was not changed",
    );
  return java.replace(created, (line) => `${line}\n        ${CALL}`);
}
