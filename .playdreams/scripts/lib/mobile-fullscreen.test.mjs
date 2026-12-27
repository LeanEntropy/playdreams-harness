import assert from "node:assert/strict";
import { test } from "node:test";
import { activityFile, blackBackground, fullScreenActivity } from "./mobile-fullscreen.mjs";

// MainActivity.java as each Capacitor makes it (8.7.1 and 9.2.0).
const EIGHT = `package com.studio.mygame;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {}
`;
const NINE = `package com.studio.mygame;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
`;
const count = (text, part) => text.split(part).length - 1;

for (const [major, java] of Object.entries({
  8: EIGHT,
  9: NINE,
  "9 with \\r\\n": NINE.replaceAll("\n", "\r\n"),
}))
  test(`Capacitor ${major}: the bars a swipe brings in leave by themselves`, () => {
    const out = fullScreenActivity(java);
    assert.match(
      out,
      /super\.onCreate\(savedInstanceState\);\s+\/\/[^;]*WindowCompat\.getInsetsController\([^;]*BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE\);/,
    );
    assert.equal(count(out, "void onCreate("), 1);
    assert.equal(count(out, "{"), count(out, "}"));
    assert.equal(
      out.includes("EdgeToEdge.enable(this);"),
      java.includes("EdgeToEdge.enable(this);"),
    );
    assert.equal(fullScreenActivity(out), out, "applying it twice changes nothing");
  });

// The two themes of Capacitor's styles.xml that matter (the same in 8.7.1 and 9.2.0).
const STYLES = `<resources>
    <style name="AppTheme.NoActionBar" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="windowActionBar">false</item>
        <item name="android:background">@null</item>
    </style>
    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="android:background">@drawable/splash</item>
    </style>
</resources>
`;

test("the strip beside a camera cut-out is black, not the white of the light theme", () => {
  const out = blackBackground(STYLES);
  const [, running, start] = out.split("<style ");
  assert.match(running, /<item name="android:windowBackground">@android:color\/black<\/item>/);
  assert.doesNotMatch(start, /windowBackground/, "the splash screen stays as it is");
  assert.equal(blackBackground(out), out, "applying it twice changes nothing");
  assert.throws(() => blackBackground("<resources/>"), /styles\.xml/);
});

test("another MainActivity is refused, not guessed", () => {
  assert.throws(() => fullScreenActivity("public class Main {}"), /MainActivity\.java/);
});

test("the file lies in the folder of the app ID", () => {
  assert.equal(
    activityFile("com.studio.mygame"),
    "android/app/src/main/java/com/studio/mygame/MainActivity.java",
  );
});
