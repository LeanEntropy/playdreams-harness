// HARNESS-TOOL BYPASS OBSERVER (plan 3.7, first half). A Claude-run Bash/PowerShell command that
// reaches a PAID generation API (image / video / audio) from OUTSIDE the harness — a hand-written
// `node rc_flux.mjs`, a `curl https://api.openai.com/...` — means the harness lacks a capability.
// The fix is code (give the work a harness path), so the observer files ONE `tool-gap` insight per
// session per fingerprint and nothing else. Owner rule: the command text is NEVER stored; the
// insight carries only the provider, the route (script / shell) and a model id when one is visible.
//
// Runs inside pretool-dispatch (no new process). Never blocks. Writes NOTHING on a non-match.
//
// WHAT IT SEES, and what it cannot:
//   - a network client (curl, wget, Invoke-WebRequest/RestMethod, httpie) naming a paid host;
//   - an interpreter's inline code (`node -e`, `python -c`) naming a paid host;
//   - a project-local script (.mjs/.js/.cjs/.ts/.py) outside `.playdreams/` and `node_modules/`,
//     READ (≤ SCRIPT_MAX_BYTES) for a paid host or a provider SDK import. Cached in-process by
//     path+mtime+size only: a persistent cache would be a write on every non-matching command.
//   It CANNOT see: a script over the size cap; a host assembled at runtime (env var, config file,
//   string concatenation); a script that imports the call from another module; a binary or a
//   shell script; work run in an external terminal or GUI; a command it cannot tokenize (quoted
//   separators split naively). Close those gaps with harness paths, not a wider claim.
import nodeFs from "node:fs";
import nodePath from "node:path";

export const SCRIPT_MAX_BYTES = 256 * 1024;
const SCRIPT_EXT = /\.(?:mjs|cjs|js|ts|py)$/i;
const NET_CLIENTS = new Set([
  "curl",
  "wget",
  "invoke-webrequest",
  "invoke-restmethod",
  "iwr",
  "irm",
  "http",
  "https",
  "xh",
  "aria2c",
]);
const INTERPRETERS = new Set(["node", "python", "python3", "py", "bun", "deno", "tsx", "ts-node"]);
const INLINE_FLAGS = new Set(["-e", "--eval", "-c", "-p", "--print"]);

// Paid generation hosts. A host must not be preceded by a host character, so `nofal.ai` is no hit.
const HOST = (h) =>
  new RegExp(`(?<![\\w-])(?:[\\w-]+\\.)*${h.replaceAll(".", "\\.")}(?![\\w-])`, "i");
export const PAID_HOSTS = [
  ["runcomfy", ["runcomfy.net", "runcomfy.com"]],
  ["openai", ["api.openai.com"]],
  ["google-gemini", ["generativelanguage.googleapis.com"]],
  ["google-vertex", ["aiplatform.googleapis.com"]],
  ["fal", ["fal.run", "fal.ai"]],
  ["replicate", ["replicate.com"]],
  ["elevenlabs", ["elevenlabs.io"]],
  ["bfl", ["bfl.ai", "bfl.ml"]],
  ["stability", ["api.stability.ai"]],
  ["dashscope", ["dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com"]],
  ["tripo", ["api.tripo3d.ai"]],
  ["meshy", ["api.meshy.ai"]],
  // Suno: its own sites, and the reseller API that is what scripts actually call.
  ["suno", ["suno.ai", "suno.com", "sunoapi.org"]],
].map(([provider, hosts]) => ({ provider, res: hosts.map(HOST) }));

// Provider SDK imports — script content only (a shell command does not import).
export const PAID_SDKS = [
  [
    "openai",
    /(?:from\s+["']openai["']|require\(\s*["']openai["']\s*\)|^\s*(?:import|from)\s+openai\b)/m,
  ],
  ["fal", /(?:["']@fal-ai\/|^\s*(?:import|from)\s+fal_client\b)/m],
  [
    "google-gemini",
    /(?:["']@google\/genai["']|^\s*(?:import|from)\s+google\.(?:genai|generativeai)\b)/m,
  ],
  [
    "replicate",
    /(?:from\s+["']replicate["']|require\(\s*["']replicate["']\s*\)|^\s*(?:import|from)\s+replicate\b)/m,
  ],
  ["elevenlabs", /(?:["']@?elevenlabs(?:\/[\w-]+)?["']|^\s*(?:import|from)\s+elevenlabs\b)/m],
].map(([provider, re]) => ({ provider, re }));

// A model id, when one is visible. First match wins; the result is reduced to id characters.
const MODEL_RES = [
  /\b(?:blackforestlabs|black-forest-labs)\/[\w./-]+/i,
  /\bflux[\w./-]*/i,
  /\bgpt-image-[\w.-]+/i,
  /\bdall-e-\d\b/i,
  /\bimagen-[\w.-]+/i,
  /\bveo-[\w.-]+/i,
  /\bgemini-omni-[\w.-]+/i,
  /\bwan-?\d[\w./-]*/i,
  /\beleven_[a-z0-9_]+/i,
  /\bgemini-[\w.-]*image[\w.-]*/i,
  /\b(?:stable-diffusion|sdxl)[\w.-]*/i,
  /\b(?:seedance|kling)[\w.-]*/i,
];
export function modelIn(text) {
  for (const re of MODEL_RES) {
    const m = re.exec(text);
    if (m) return m[0].replace(/[^\w./-]/g, "").slice(0, 80);
  }
  return "";
}

export const providerOfHost = (text) =>
  PAID_HOSTS.find((p) => p.res.some((re) => re.test(text)))?.provider ?? null;
const providerOfSdk = (text) => PAID_SDKS.find((p) => p.re.test(text))?.provider ?? null;

// Naive segmentation: `&&`, `||`, `;`, `|` and newlines. Quoted separators split too — an accepted
// blind spot (see the header), never a false positive by itself: a hit still needs a paid host.
const segments = (cmd) => String(cmd).split(/&&|\|\||[;|\n]/);
const unquote = (t) => t.replace(/^["'`]+|["'`]+$/g, "");
const ENV_ASSIGN = /^[A-Za-z_][\w]*=/;
const PREFIX_WORDS = new Set(["&", "call", "time", "exec", "env", "start", "cmd", "/c"]);

function headOf(tokens) {
  let i = 0;
  while (
    i < tokens.length &&
    (ENV_ASSIGN.test(tokens[i]) || PREFIX_WORDS.has(tokens[i].toLowerCase()))
  )
    i++;
  return i;
}
const baseName = (t) =>
  nodePath
    .basename(t.replaceAll("\\", "/"))
    .toLowerCase()
    .replace(/\.exe$/, "");

// A script path is the harness's own (or vendored) when it lives under .playdreams/ or node_modules/.
export const isHarnessPath = (p) =>
  /(?:^|\/)(?:\.playdreams|node_modules)\//i.test(p.replaceAll("\\", "/"));

const scriptCache = new Map(); // `${abs}|${mtimeMs}|${size}` -> { provider, model } | null
export function scanScript(abs, fsLike = nodeFs) {
  let st;
  try {
    st = fsLike.statSync(abs);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size > SCRIPT_MAX_BYTES) return null;
  const key = `${abs}|${st.mtimeMs}|${st.size}`;
  if (scriptCache.has(key)) return scriptCache.get(key);
  let hit = null;
  try {
    const text = fsLike.readFileSync(abs, "utf8");
    const provider = providerOfHost(text) ?? providerOfSdk(text);
    if (provider) hit = { provider, model: modelIn(text) };
  } catch {
    hit = null;
  }
  scriptCache.set(key, hit);
  return hit;
}

/**
 * The bypasses one shell command makes: [{ provider, via: "script"|"shell", model }], deduped,
 * [] when none. Pure apart from reading a candidate script (statSync + readFileSync, capped).
 */
export function detectBypass(command, { cwd = process.cwd(), fsLike = nodeFs } = {}) {
  if (typeof command !== "string" || command.length === 0) return [];
  const hits = new Map();
  const add = (h) => {
    if (h) hits.set(`${h.provider}|${h.via}|${h.model}`, h);
  };
  for (const seg of segments(command)) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean).map(unquote);
    const at = headOf(tokens);
    if (at >= tokens.length) continue;
    const head = baseName(tokens[at]);
    const rest = tokens.slice(at + 1);
    if (
      NET_CLIENTS.has(head) ||
      (INTERPRETERS.has(head) && rest.some((t) => INLINE_FLAGS.has(t)))
    ) {
      const provider = providerOfHost(seg);
      if (provider) add({ provider, via: "shell", model: modelIn(seg) });
      continue;
    }
    let script = null;
    if (SCRIPT_EXT.test(tokens[at])) script = tokens[at];
    else if (INTERPRETERS.has(head))
      script = rest.find((t) => SCRIPT_EXT.test(t) && !t.startsWith("-"));
    if (!script || isHarnessPath(script)) continue;
    const abs = nodePath.resolve(cwd, script);
    if (isHarnessPath(abs)) continue;
    const found = scanScript(abs, fsLike);
    if (found) add({ provider: found.provider, via: "script", model: found.model });
  }
  return [...hits.values()];
}

// The studio's own paths around its approval card (plan "One engine"): running the generator CLI
// directly (it skips the studio collection), calling the generator from `node -e`, and an art-gen
// command carrying its own --approve-usd (a caller approving its own spend). The studio spawns the CLI as a child process,
// which no shell hook sees, so this never blocks the studio itself.
const scriptOf = (tokens, at) => {
  if (SCRIPT_EXT.test(tokens[at])) return baseName(tokens[at]);
  if (!INTERPRETERS.has(baseName(tokens[at]))) return null;
  const s = tokens.slice(at + 1).find((t) => SCRIPT_EXT.test(t) && !t.startsWith("-"));
  return s ? baseName(s) : null;
};

// A HINT, NOT THE ENFORCEMENT: the spending cap is checked inside the generator itself
// (generator-spend.mjs), whatever imports it. This only answers the common honest shortcut early,
// with the command to use instead: a line that starts with `node -e` and calls a paid function of
// jen-generate(-cli).mjs. Every other form is left to the generator, on purpose: a cleverer parser
// here would only add false blocks.
const NODE_EVAL =
  /^\s*(?:cd\s+\S+\s*&&\s*)?(?:&\s*)?(?:\w+=\S*\s+)*node(?:\.exe)?\s+(?:--[\w-]+(?:=\S+)?\s+)*(?:-e|-p|-pe|--eval|--print)[\s=]/;
const GENERATOR = /[^\s"'`]*jen-generate(?:-cli)?\.mjs/g;
const PAID_CALL = /\b(?:generate|runBatch|probeBackend)\s*\(/;
const inlineSpend = (cmd) =>
  NODE_EVAL.test(cmd) && cmd.search(GENERATOR) >= 0 && PAID_CALL.test(cmd.replace(GENERATOR, ""));

/** The studio bypasses one shell command makes: "direct-cli" | "self-approval" | "inline-import". */
export function detectStudioBypass(command) {
  if (typeof command !== "string" || command.length === 0) return [];
  const hits = new Set();
  for (const seg of segments(command)) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean).map(unquote);
    const at = headOf(tokens);
    if (at >= tokens.length) continue;
    const script = scriptOf(tokens, at);
    if (script === "jen-generate-cli.mjs") hits.add("direct-cli");
    if (script === "art-gen.mjs" && tokens.some((t) => /^--approve-usd(?:=|$)/i.test(t)))
      hits.add("self-approval");
  }
  if (inlineSpend(command)) hits.add("inline-import");
  return [...hits];
}

export const ART_GEN_CMD = "node .playdreams/scripts/art-gen.mjs generate";

/**
 * The art-gen command equal to a direct jen-generate-cli call: art-gen takes every one of the
 * CLI's flags under the same name, so the arguments carry over verbatim. Null when the command
 * names no jen-generate-cli.mjs.
 */
export function studioEquivalent(command) {
  if (typeof command !== "string") return null;
  for (const seg of segments(command)) {
    const m = /jen-generate-cli\.mjs["']?(.*)$/s.exec(seg);
    if (m) return `${ART_GEN_CMD}${m[1].trimEnd()}`;
  }
  return null;
}

/** The insight text for one bypass. Provider + route + model only — never the command. */
export function bypassObservation({ provider, via, model }) {
  const route = via === "script" ? "a non-harness script" : "a raw shell command";
  return `harness tool bypassed: ${route} called the paid ${provider} generation API${model ? ` (model ${model})` : ""}`;
}
export const BYPASS_SUGGESTION =
  "Give this work a harness path (the studio, art-gen.mjs, or a new wrapper) so its spend reaches the cost ledger and budget gate; the missing capability is the gap to close.";
