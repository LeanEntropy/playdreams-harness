// A false alarm stops a build, so most of these are about what must NOT count as a secret. The sample keys
// are put together here: none of them is real, and no scanner should find one in this file.
import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeKnown, judgeVariable, looksRandom, shapesIn } from "./secret-shapes.mjs";

const mix = "aB3dE5gH7jK9mN1pQ4sT6vW8yZ0cF2hJ"; // 32
const long = mix.repeat(3);
const hex = "3f9a1c7e5b2d8046".repeat(3);
const jwt = (payload) =>
  ["eyJhbGciOiJIUzI1NiJ9", Buffer.from(JSON.stringify(payload)).toString("base64url"), long].join(
    ".",
  );
const pem = (body, nl = "\n") => ["-----BEGIN ", "PRIVATE KEY-----", nl, body].join("");

test("real key formats are certain, in source and in packed text", () => {
  const cases = {
    "a private key": pem(`${long}\n${long}\n`),
    "an Anthropic API key": `sk-ant-${"api03"}-${long}`,
    "an OpenAI API key": `const k = "sk-${"proj"}-${long}"`,
    "a Stripe secret key": `sk_${"live"}_${mix}`,
    "an ElevenLabs API key": `sk_${hex}`,
    "a GitHub token": `ghp_${`${mix}abcd`}`,
    "a CivCharts API key": `{"key":"cc_${mix}"}`,
    "a Telegram bot token": `123456789:AA${mix}x`,
    "a Supabase service key": jwt({ iss: "supabase", role: "service_role", ref: "game" }),
    "a database password": `postgres://admin:${mix}@db.host.net/game`,
  };
  for (const [name, text] of Object.entries(cases)) assert.deepEqual(shapesIn(text), [name], name);
  // A Google service account file: the key is one JSON string.
  assert.deepEqual(shapesIn(JSON.stringify({ private_key: pem(long + long) })), ["a private key"]);
});

test("what belongs in an app, or is no key at all, is no finding", () => {
  const fine = [
    `"current_key": "AIza${mix}abc"`, // google-services.json, firebaseConfig
    `pk_${"live"}_${mix}`, // a publishable key
    `sk_${"test"}_${mix}`,
    "ca-app-pub-3940256099942544~3347511713",
    "G-ABCDEF1234",
    "https://abc123@o1.ingest.sentry.io/42",
    jwt({ iss: "supabase", role: "anon" }),
    jwt({ sub: "player" }),
    pem(""), // the header alone, as every TLS library has it
    `-----BEGIN PUBLIC KEY-----\n${long}`,
    `-----BEGIN CERTIFICATE-----\n${long}`,
    `sk-ant-${"api03"}-${"x".repeat(90)}`,
    `sk-${"proj"}-your-key-goes-here-your-key-goes-here-1234`,
    "postgres://user:password@localhost/game",
    `postgres://user:$${"{DB_PASSWORD}"}@db/game`,
    "mask-image task-force-one-two-three-four-five-six-seven-eight",
    "uid://b3k2j1h4g5f6d", // Godot
    "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
  ];
  for (const text of fine) assert.deepEqual(shapesIn(text), [], text.slice(0, 40));
});

test("cc_ in ordinary code or packed data is no CivCharts key", () => {
  const fine = [
    "cc_type cc_duration cc_system.gd",
    "cc_stun_duration_level_2 cc_icon_64x64_disabled_v2",
    "cc_aes256ctr_init_block_avx2 cc_chacha20poly1305_seal",
    "cc_onPlayerStunned2ndTimeByEnemy",
    "cc_20261226_build_number_0001",
    `${mix}cc_${mix}`, // the middle of a long packed text
    `x-cc_${mix}`,
    "cc_your-key-goes-here-aB3dE5gH7jK9mN1p",
  ];
  for (const text of fine) assert.deepEqual(shapesIn(text), [], text.slice(0, 50));
  assert.deepEqual(shapesIn(`cc_${hex.slice(0, 32)}`), ["a CivCharts API key"]);
});

test("a variable is certain only when its name or value leaves no doubt", () => {
  const sure = [
    ["VITE_STRIPE_SECRET_KEY", mix.slice(0, 12)],
    ["VITE_ADMIN_PASSWORD", "hunter22"],
    ["VITE_DB_PASSWORD", "swordfish"],
    ["VITE_ANYTHING", `sk-${"proj"}-${long}`],
    ["VITE_FIREBASE_PRIVATE_KEY", mix],
    ["VITE_LOGIN_PASSWORD", mix],
  ];
  for (const [k, v] of sure) assert.equal(judgeVariable(k, v), "sure", k);
  const maybe = [
    ["VITE_LEVEL_PASSWORD", "swordfish"], // a riddle in the game
    ["VITE_ROOM_SECRET", "attic"],
    ["VITE_API_TOKEN", mix],
  ];
  for (const [k, v] of maybe) assert.equal(judgeVariable(k, v), "maybe", k);
  const fine = [
    ["VITE_FIREBASE_API_KEY", `AIza${mix}abc`],
    ["VITE_RECAPTCHA_SITE_KEY", mix],
    ["VITE_SUPABASE_ANON_KEY", jwt({ role: "anon" })],
    ["VITE_SHOW_PASSWORD", "true"],
    ["VITE_MAX_TOKENS", "4000"],
    ["VITE_API_URL", "https://api.game.net"],
    ["VITE_CLIENT_SECRET", ""],
    ["VITE_API_SECRET", "your-secret-here"],
    ["VITE_TITLE", "The Secret of the Island"],
  ];
  for (const [k, v] of fine) assert.equal(judgeVariable(k, v), null, k);
});

test("a known secret's value counts, unless it is an ordinary word or belongs in the app", () => {
  assert.equal(judgeKnown("OPENAI_API_KEY", mix), "sure");
  assert.equal(judgeKnown("GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD", "mygame2024"), "maybe");
  assert.equal(judgeKnown("GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD", mix), null);
  assert.equal(judgeKnown("GOOGLE_SERVICE_INFO_PLIST_BASE64", long), null);
  const google = `AIza${mix}abc`;
  assert.equal(judgeKnown("GOOGLE_API_KEY", google), "sure");
  assert.equal(judgeKnown("GOOGLE_API_KEY", google, new Set([google])), null, "Firebase's own key");
  assert.equal(judgeKnown("ADMOB_PUBLISHER_ID", "pub-3940256099942544"), null);
  assert.equal(judgeKnown("MY_ADMIN_PASSWORD", "swordfish"), "sure");
  assert.equal(judgeKnown("MY_STUDIO_NAME", "Blue Lamp Games"), "maybe");
});

test("a key that an analytics or ad SDK needs in the app is no finding; other keys are", () => {
  for (const k of [
    "GAMEANALYTICS_SECRET_KEY",
    "GAME_ANALYTICS_IOS_SECRET_KEY",
    "GA_ANDROID_SECRET_KEY",
    "VITE_GAMEANALYTICS_SECRET_KEY",
    "ADJUST_APP_SECRET",
    "SINGULAR_SDK_SECRET",
    "FACEBOOK_CLIENT_TOKEN",
  ]) {
    assert.equal(judgeVariable(k, mix), null, k);
    assert.equal(judgeKnown(k, mix), null, k);
  }
  for (const k of ["FACEBOOK_APP_SECRET", "IRONSOURCE_SECRET_KEY", "MEGA_SECRET_KEY"])
    assert.equal(judgeVariable(k, mix), "sure", k);
  const other = `sk_${"live"}_${mix}`;
  assert.equal(judgeVariable("GAMEANALYTICS_SECRET_KEY", other), "sure", "another key by its name");
});

test("looksRandom: words, names and passphrases are not random", () => {
  for (const v of ["password", "MyGame2024", "correct horse battery", "adventuregame"])
    assert.equal(looksRandom(v), false, v);
  for (const v of ["x9$Kd2!q", mix, hex]) assert.equal(looksRandom(v), true, v);
});
