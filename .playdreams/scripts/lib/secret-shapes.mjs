// secret-shapes — what is certainly a password or key, and what only looks like one. A certain one stops a
// build until the user decides (lib/build-secrets.mjs), so the rules here are narrow: a known key format, a
// known secret's own value, or a name that can mean nothing else. Everything else is at most a warning.
// Keys that belong in an app (Firebase and Google services client keys, store and analytics ids,
// publishable keys) are no finding at all. Nothing here returns a value, only names.
import { canonicalName, classOf, isSecretKey } from "./env-keys.mjs";
import { CIVCHARTS_SHAPE } from "./secret-prefixes.mjs";

// Registry secrets whose content is meant to be inside the app, or that everybody knows.
const IN_APP = new Set([
  "GOOGLE_SERVICE_INFO_PLIST_BASE64",
  "GAMEANALYTICS_IOS_SECRETS_TRES_BASE64",
  "IOS_PROFILE_BASE64",
  "GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD",
]);

const PEM =
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----(?:\\+[nr]|\s)*(?:[A-Za-z0-9+/=]|\\+[nr]|\s){100,}/g;
/** Formats that are always a secret. `skip` sorts out matches that are not one after all. */
const SHAPES = [
  ["a private key", PEM],
  ["an Anthropic API key", /\bsk-ant-(?:api|admin)\d\d-[\w-]{80,}/g],
  ["an OpenAI API key", /\bsk-(?:proj|svcacct|admin)-[\w-]{40,}/g],
  ["an OpenAI API key", /\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b/g],
  ["a Stripe secret key", /\b[sr]k_live_[A-Za-z0-9]{24,}/g],
  ["an ElevenLabs API key", /\bsk_[0-9a-f]{48}\b/g],
  ["a GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36}\b/g],
  ["a GitHub token", /\bgithub_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}\b/g],
  ["a GitLab token", /\bglpat-[\w-]{20}\b/g],
  ["an npm token", /\bnpm_[A-Za-z0-9]{36}\b/g],
  ["a Slack token", /\bxox[abprs]-\d{8,}-[\w-]{20,}/g],
  ["a Telegram bot token", /\b\d{8,10}:AA[\w-]{33}\b/g],
  ["a CivCharts API key", new RegExp(`(?<![\\w-])${CIVCHARTS_SHAPE}`, "g"), ordinaryName],
  ["a SendGrid key", /\bSG\.[\w-]{22}\.[\w-]{43}\b/g],
  ["a Supabase service key", /\beyJ[\w-]{8,}\.eyJ[\w-]{16,}\.[\w-]{16,}/g, notServiceRole],
  [
    "a database password",
    /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^\s/:@"'`<>${}]+:[^\s/@"'`<>${}]{6,}@[\w.-]+/g,
    (m) =>
      /@(?:localhost|127\.|0\.0\.0\.0|example\.)/.test(m) ||
      /:(?:password|passwd|secret)@/i.test(m),
  ],
];

/** cc_ also starts names in ordinary code. A key has a long run where the kind of character keeps changing. */
function ordinaryName(text) {
  const runs = text.slice(3).split(/[_-]/);
  const count = (s, re) => s.match(re)?.length ?? 0;
  const mixed = (s) => count(s, /[a-z]+|[A-Z]+|\d+/g) >= 6 && count(s, /\d+/g) >= 2;
  return !runs.some((run) => run.length >= 12 && mixed(run));
}

function notServiceRole(jwt) {
  try {
    const { role } = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8"));
    return role !== "service_role";
  } catch {
    return true;
  }
}

// An example, not a key: one character repeated, or words that say so.
const PLACEHOLDER =
  /(.)\1{7}|your|example|placeholder|dummy|changeme|redacted|0123456789|abcdefgh/i;

/** Names of the key formats found in `text`, once each. */
export function shapesIn(text) {
  const found = new Set();
  for (const [name, re, skip] of SHAPES) {
    if (found.has(name)) continue;
    for (const [m] of text.matchAll(re))
      if (!PLACEHOLDER.test(m) && !skip?.(m)) {
        found.add(name);
        break;
      }
  }
  return [...found];
}

const PRIVATE =
  /(?:^|_)(?:PRIVATE_KEY|SECRET_KEY|CLIENT_SECRET|API_SECRET|APP_SECRET|SERVICE_ROLE(?:_KEY)?)$/;
const PASSWORD = /(?:^|_)(?:PASSWORD|PASSWD|PASS|PWD|SECRET|TOKEN)$/;
const ACCESS = /(?:^|_)(?:ADMIN|DB|DATABASE|SMTP|ROOT|SERVER|SQL|FTP|SSH|KEYSTORE)_/;
// Keys called secret that the provider's own SDK needs inside the app: GameAnalytics, Adjust, Singular,
// devtodev and Facebook's client token. Their other keys (a reporting key, a password) are not here.
const IN_SDK =
  /(?:^|_)(?:(?:GAME_?ANALYTICS|GA|DEVTODEV)_(?:\w+_)?SECRET_?KEY|(?:GAME_?ANALYTICS|DEVTODEV)_SECRET|ADJUST_(?:APP_)?SECRET|SINGULAR_(?:SDK_)?SECRET(?:_KEY)?|(?:FACEBOOK|FB|META)_CLIENT_TOKEN)$/;
const PUBLIC =
  /FIREBASE|GOOGLE_SERVICES|ANALYTICS|\bGA4?_|ADMOB|SENTRY_DSN|PUBLISHABLE|PUBLIC_KEY|ANON_KEY|SITE_KEY|MEASUREMENT_ID|CLIENT_ID|APP_ID|MAPS|STORE_ID/;
const PLAIN = /^(?:true|false|yes|no|on|off|\d+(?:\.\d+)?|https?:\/\/\S*|[./]\S*)$/i;

/** Could anybody mistake this value for an ordinary word? Then finding it in an app proves nothing. */
export function looksRandom(value) {
  const v = String(value);
  if (/\s/.test(v) || /^[A-Za-z]+\d{0,4}$/.test(v)) return false;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(v)).length;
  return v.length >= 16 ? kinds >= 2 && /\d/.test(v) : v.length >= 8 && kinds >= 3;
}

/** A variable that will be in the app: "sure" a secret, "maybe" one, or null. */
export function judgeVariable(key, value) {
  const name = String(key).toUpperCase();
  const v = String(value ?? "").trim();
  if (!v || PLAIN.test(v) || PLACEHOLDER.test(v)) return null;
  if (shapesIn(v).length) return "sure";
  if (IN_SDK.test(name)) return null;
  if (PRIVATE.test(name)) return v.length >= 8 ? "sure" : "maybe";
  if (PUBLIC.test(name)) return null;
  if (PASSWORD.test(name)) {
    if (v.length >= 6 && ACCESS.test(name)) return "sure";
    return looksRandom(v) && !name.endsWith("TOKEN") ? "sure" : "maybe";
  }
  return null;
}

/** The value of a secret the harness knows was found: "sure", "maybe" or null (belongs in an app). */
export function judgeKnown(key, value, appKeys = new Set()) {
  const name = canonicalName(key);
  if (IN_APP.has(name) || appKeys.has(value)) return null;
  if (IN_SDK.test(name.toUpperCase())) return null; // another key in its value is found by its format
  if (isSecretKey(name)) return looksRandom(value) ? "sure" : "maybe";
  if (classOf(name) !== "unclassified" || PUBLIC.test(name.toUpperCase())) return null;
  return judgeVariable(name, value) ?? "maybe";
}
