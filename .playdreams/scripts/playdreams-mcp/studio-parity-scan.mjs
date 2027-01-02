// The Studio page's surface, read from its shipped sources (plan 2026-11-20 X0): the parity test
// (studio-parity.test.mjs) checks every item here against PAGE_ACTIONS (studio-parity.mjs). Pure
// text scanning over [{ file, text }]; nothing runs the page.
//   actions   every data-action value the page renders (attribute or `dataset.action = "…"`)
//   controls  every <button>, <select>, <input> and <textarea> opening tag in page markup, with
//             whether it carries data-action or data-local
//   writes    every write the page sends: apiFetch / fetch / apiMutate / call / post with a method
//             other than GET (or a body, for settings' call), its route normalised
//             ("POST sprite/save", "PUT selection/:p/:p"), whether it sends the page key (keyed)
//             and whether its body carries a confirm (confirm)
//   unresolved  a write whose route is a variable the scanner cannot read: allowed only for the
//             transport wrappers named in WRAPPERS (they forward a caller's literal route)
const CONTROL_RE = /<(button|select|input|textarea)\b/g;
const CALL_RE = /\b(apiFetch|fetch|apiMutate|call|post|api)\(/g;
const ACTION_ATTR_RE = /data-action="([a-z_]+)"/g;
const ACTION_SET_RE = /dataset\.action\s*=\s*"([a-z_]+)"/g;
const PREFIX = "/api/art-studio/";

/** The transport wrappers whose own call forwards a variable route. "file:callee:arg". */
export const WRAPPERS = new Set([
  "picker-actions.js:apiFetch:path",
  "settings.js:fetch:path",
  "studio-call.js:fetch:path",
  "studio-chat-http.js:fetch:path",
  "studio-approval.js:post:path",
  // The Characters page's local `post` closures forward a caller's literal job route.
  'characters/chain.js:api:"plugin/characters/"+route',
  'characters/jobs.js:apiFetch:"plugin/characters/"+route',
  'characters/jobs.js:apiFetch:"plugin/characters/"+name',
  'characters/requests.js:api:"plugin/characters/"+route',
]);
// A file whose local `post` is a closure over one literal write (`deps.post ?? ((body) => …)`):
// its calls pass a body, and the closure's own apiFetch is the write scanned.
const LOCAL_POST_RE = /\bconst post = deps\.post \?\?/;
const READS = new Set(["GET", "HEAD"]);

const lineOf = (text, i) => text.slice(0, i).split("\n").length;

/** The end (index after the closing char) of a balanced (…) / `…${…}…` run starting at `open`. */
function balanced(text, open) {
  const stack = [text[open]];
  let i = open + 1;
  while (i < text.length && stack.length) {
    const c = text[i];
    const top = stack[stack.length - 1];
    if (top === "`") {
      if (c === "\\") i++;
      else if (c === "`") stack.pop();
      else if (c === "$" && text[i + 1] === "{") {
        stack.push("{");
        i++;
      }
    } else if (top === '"' || top === "'") {
      if (c === "\\") i++;
      else if (c === top) stack.pop();
    } else if (c === '"' || c === "'" || c === "`") stack.push(c);
    else if (c === "(" || c === "{" || c === "[") stack.push(c);
    else if (c === ")" || c === "}" || c === "]") stack.pop();
    i++;
  }
  return i;
}

/** The text of an opening tag from `<` to its `>`, skipping `${…}` interpolations. */
function tagText(text, start) {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === "$" && text[i + 1] === "{") i = balanced(text, i + 1);
    else if (text[i] === ">") return text.slice(start, i + 1);
    else i++;
  }
  return text.slice(start);
}

/** The top-level comma-separated arguments of a call's argument text (without the parens). */
function splitArgs(inner) {
  const out = [];
  let depth = 0;
  let quote = null;
  let from = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      else if (quote === "`" && c === "$" && inner[i + 1] === "{") {
        i = balanced(inner, i + 1) - 1;
      }
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) {
      out.push(inner.slice(from, i).trim());
      from = i + 1;
    }
  }
  const last = inner.slice(from).trim();
  if (last) out.push(last);
  return out;
}

/**
 * A route literal: "x" or `x${…}` → its text with interpolations as ":p"; "x?"+query → "x?" (a
 * query appended to a literal path); else null.
 */
function literal(arg) {
  const m = /^(["'])([^"'`]*)\1$/.exec(arg);
  if (m) return m[2];
  const q = /^(["'])([^"'`]*\?[^"'`]*)\1\s*\+/.exec(arg);
  if (q) return q[2];
  if (arg.startsWith("`") && balanced(arg, 0) === arg.length) {
    let s = "";
    for (let i = 1; i < arg.length - 1; i++) {
      if (arg[i] === "$" && arg[i + 1] === "{") {
        i = balanced(arg, i + 1) - 1;
        s += ":p";
      } else s += arg[i];
    }
    return s;
  }
  return null;
}

/** `const NAME = "…"` constants in one file (routes named by a constant). */
function constants(text) {
  const out = new Map();
  for (const m of text.matchAll(/\bconst\s+([A-Z_][A-Z0-9_]*)\s*=\s*("[^"]*"|'[^']*')/g))
    out.set(m[1], m[2].slice(1, -1));
  return out;
}

/** The route literal a local variable was last set to before `at` (`url = "x?"+params`); else null. */
function variable(text, name, at) {
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  let found = null;
  for (const m of text.slice(0, at).matchAll(new RegExp(`\\b${name}\\s*=(?![=>])\\s*`, "g"))) {
    const start = m.index + m[0].length;
    found = literal(
      splitArgs(text.slice(start, text.indexOf("\n", start)).replace(/;\s*$/, ""))[0] ?? "",
    );
  }
  return found;
}

// A plugin page (source `plugin: "<id>"`) names its own routes by leaf ("job-status"): the host
// serves them at plugin/<id>/<leaf>, the same route its plugin/<id>/... literals name.
const route = (raw, plugin) => {
  let r = raw.split("?")[0];
  if (r.startsWith(PREFIX)) r = r.slice(PREFIX.length);
  if (plugin && !r.includes("/")) r = `plugin/${plugin}/${r}`;
  return r.replace(/:p(?=[^/]|$)[^/]*/g, ":p");
};

function methodOf(callee, args, rest) {
  const m = /\bmethod:\s*"([A-Z]+)"/.exec(rest);
  if (m) return m[1];
  if (callee === "apiMutate" || callee === "post") return "POST";
  if (callee === "call") return args.length > 1 && /\bbody\b/.test(rest) ? "POST" : "GET";
  return "GET";
}

/** scanPage([{ file, text, plugin? }]) → { actions, controls, writes, unresolved }. */
export function scanPage(sources) {
  const actions = new Map(); // value → [file:line]
  const controls = [];
  const writes = [];
  const unresolved = [];
  for (const { file, text, plugin } of sources) {
    for (const re of [ACTION_ATTR_RE, ACTION_SET_RE])
      for (const m of text.matchAll(re)) {
        const at = `${file}:${lineOf(text, m.index)}`;
        actions.set(m[1], [...(actions.get(m[1]) ?? []), at]);
      }
    for (const m of text.matchAll(CONTROL_RE)) {
      const tag = tagText(text, m.index);
      const marked = /\bdata-(action|local)\b/.test(tag);
      controls.push({ file, line: lineOf(text, m.index), tag: m[1], marked, text: tag });
    }
    const consts = constants(text);
    for (const m of text.matchAll(CALL_RE)) {
      if (/function\s*$|\.\s*$/.test(text.slice(Math.max(0, m.index - 10), m.index))) continue;
      const open = m.index + m[0].length - 1;
      const inner = text.slice(open + 1, balanced(text, open) - 1);
      const args = splitArgs(inner);
      const callee = m[1];
      const pathArg = callee === "apiMutate" ? args[1] : args[0];
      const rest = args.slice(callee === "apiMutate" ? 2 : 1).join(",");
      const method = methodOf(callee, args, rest);
      if (READS.has(method) || pathArg === undefined) continue;
      const raw = literal(pathArg) ?? consts.get(pathArg) ?? variable(text, pathArg, m.index);
      if (raw === null && callee === "post" && LOCAL_POST_RE.test(text)) continue;
      const at = { file, line: lineOf(text, m.index), callee };
      if (raw === null) {
        if (!WRAPPERS.has(`${file}:${callee}:${pathArg}`)) unresolved.push({ ...at, arg: pathArg });
        continue;
      }
      const keyed = /\bkeyed(\s*:\s*true|\(\))|x-pd-page-key/.test(rest);
      const confirm = /\bconfirm\w*\b/i.test(rest);
      writes.push({ ...at, method, route: `${method} ${route(raw, plugin)}`, keyed, confirm });
    }
  }
  return { actions, controls, writes, unresolved };
}
