// Vite's env loading, reproduced for the client-exposure pre-check: dotenv parsing (last line wins,
// quoted and multi-line values), the four files Vite loads for a mode (later files override earlier),
// and dotenv-expand's `${X}`, `$X`, `${X:-default}`, `${X-default}` and `\$` escapes — multi-hop and
// nested defaults included. Lookups try the process env Vite would see first, then the files
// (dotenv-expand's order). CONSERVATIVE on purpose: every name an expansion REACHES is reported,
// including both a variable and its default, so the guard never under-reports a reference.
import nodePath from "node:path";

const LINE =
  /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;

// dotenv.parse, verbatim semantics.
export function parseDotenv(text) {
  const out = {};
  for (const m of String(text).replace(/\r\n?/gm, "\n").matchAll(LINE)) {
    let v = (m[2] || "").trim();
    const q = v[0];
    v = v.replace(/^(['"`])([\s\S]*)\1$/gm, "$2");
    if (q === '"') v = v.replace(/\\n/g, "\n").replace(/\\r/g, "\r");
    out[m[1]] = v;
  }
  return out;
}

export const viteEnvFiles = (mode) => [".env", ".env.local", `.env.${mode}`, `.env.${mode}.local`];

// → { parsed: {KEY: raw}, fileOf: {KEY: file} } over the mode's files, later files winning.
export function loadViteFiles(dir, mode, fs) {
  const parsed = {};
  const fileOf = {};
  for (const f of viteEnvFiles(mode)) {
    let text;
    try {
      text = fs.readFileSync(nodePath.join(dir, f), "utf8");
    } catch {
      continue;
    }
    for (const [k, v] of Object.entries(parseDotenv(text))) {
      parsed[k] = v;
      fileOf[k] = f;
    }
  }
  return { parsed, fileOf };
}

const NAME = /[A-Za-z_][A-Za-z0-9_]*/y;

// Expand one key → { value, refs: Set<name> } (refs = every name reached, transitively).
export function expandKey(key, { parsed, env = {} }) {
  const refs = new Set();
  const resolve = (name, stack) => {
    refs.add(name);
    if (env[name] !== undefined && env[name] !== "") return env[name];
    if (!Object.hasOwn(parsed, name) || stack.has(name)) return undefined;
    return interp(parsed[name], new Set([...stack, name]));
  };
  const interp = (s, stack) => {
    let out = "";
    for (let i = 0; i < s.length; ) {
      if (s[i] === "\\" && s[i + 1] === "$") {
        out += "$";
        i += 2;
      } else if (s[i] === "$" && s[i + 1] === "{") {
        let depth = 1;
        let j = i + 2;
        for (; j < s.length && depth; j++) depth += s[j] === "{" ? 1 : s[j] === "}" ? -1 : 0;
        const body = s.slice(i + 2, depth ? j : j - 1);
        const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:(:?-)([\s\S]*))?$/.exec(body);
        if (m) {
          const v = resolve(m[1], stack);
          const def = m[2] === undefined ? undefined : interp(m[3], stack); // reached either way
          out += m[2] === ":-" ? v || def || "" : m[2] === "-" ? (v ?? def ?? "") : (v ?? "");
        }
        i = j;
      } else if (s[i] === "$") {
        NAME.lastIndex = i + 1;
        const m = NAME.exec(s);
        if (m) {
          out += resolve(m[0], stack) ?? "";
          i = NAME.lastIndex;
        } else out += s[i++];
      } else out += s[i++];
    }
    return out;
  };
  const value = resolve(key, new Set());
  refs.delete(key);
  return { value: value ?? "", refs };
}
