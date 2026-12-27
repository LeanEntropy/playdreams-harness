// The names block-secret-reads.mjs protects. Pure.

// Example TEMPLATES stay readable: a name whose LAST dot-segment is a template word, optionally
// followed by ONE sidecar suffix — `.env.example`, `.env.local.example`, `x.example`,
// `.env.publisher.example.harness-new`, `.env.example.bak`. Case-sensitive, so `.ENV.EXAMPLE` stays
// secret, and `.env.example.local` stays secret (`.local` marks real values). Every other `.env` or
// `.env.<a>.<b>…` name is secret, case-insensitively. A real secret cannot be renamed INTO a template
// name without first being read, and that `cp`/`mv .env …` read is blocked below.
const TEMPLATE_WORD = /^(?:example|sample|template|dist)$/;
const SIDECAR_SUFFIX = /^(?:harness-new|bak|orig)$/;
export function isTemplateName(raw) {
  const segs = String(raw).split(".");
  let end = segs.length;
  if (end > 2 && SIDECAR_SUFFIX.test(segs[end - 1])) end--;
  return end >= 2 && TEMPLATE_WORD.test(segs[end - 1]);
}
export const ENV_NAME = /^\.env(?:\.[\w-]+)*$/i;

// Signing/credential material this harness's own release lane handles: .p8 (Apple App
// Store Connect), .jks/.keystore (Android signing), service-account*.json (Google Play).
export const KEY_EXT = "pem|key|p12|pfx|p8|jks|keystore";
export const KEY_FILE = new RegExp(`\\.(${KEY_EXT})$`, "i");
export const KEY_NAME = /^(id_rsa|id_ed25519|id_ecdsa|id_dsa)$/i;
export const SERVICE_ACCOUNT = /service[-_]account[\w.-]*\.json$/i;
// Sign-in files of other tools. A pattern text, so secret-text.mjs can look for a mention of one.
export const TOKEN_FILES = [
  "credentials\\.json",
  "client_secrets?[\\w.-]*\\.json",
  "secrets\\.json",
  "\\.git-credentials",
  "[._]netrc",
  "\\.pypirc",
  "\\.envrc",
].join("|");
const TOKEN_FILE = new RegExp(`^(?:${TOKEN_FILES})$`);
// A copy an editor or a person leaves beside the file: `.env~`, `id_rsa.bak`, `a.pem.txt`.
const COPY = /^(.+?)(?:~|\.(?:bak|old|orig|save|copy|backup|txt|\d+))$/i;
// The user's PD key file, its device-flow `.pending` sibling and the writer's temp files.
export const PD_KEY_FILE = /^pd-key\.json(?:\.[\w-]+)*$/i;

// Win32 opens `.env.`, `.env ` and `.env::$DATA` (an NTFS stream) as `.env`: judge the name with its
// stream suffix cut off and trailing dots/spaces stripped. Applied on every platform (fail-closed).
export const win32Name = (raw) => {
  const colon = raw.indexOf(":");
  return (colon > 0 ? raw.slice(0, colon) : raw).replace(/[. ]+$/, "");
};

/** Is this file NAME (no folders) one of the protected ones? The guard and the Companion server ask it. */
export function nameIsSecret(raw) {
  const n = win32Name(raw);
  return rawNameIsSecret(raw) || (n !== raw && n !== "" && rawNameIsSecret(n));
}

function rawNameIsSecret(raw) {
  if (isTemplateName(raw)) return false;
  if (ENV_NAME.test(raw)) return true;
  const name = raw.toLowerCase();
  if (KEY_FILE.test(name) || KEY_NAME.test(name) || SERVICE_ACCOUNT.test(name)) return true;
  if (PD_KEY_FILE.test(name) || TOKEN_FILE.test(name)) return true;
  const original = raw.length < 256 && COPY.exec(raw)?.[1]; // as typed: template names are lower case only
  if (original && rawNameIsSecret(original)) return true;
  return name === ".npmrc" || name === "credentials";
}
