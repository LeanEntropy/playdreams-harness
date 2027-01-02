// plan-lint-gut — gut-assert-arity (blocking): a GUT assert_* call in a plan's GDScript block with
// an argument count GUT does not accept. GDScript rejects it at parse time, so the plan's test never
// runs (a plan once prescribed a 3-arg assert_eq_deep; GUT 9.6 takes 2).
//
// Table: [required, max] per assert, read from the `func assert_*(…)` signatures of GUT 9.6.0's
// addons/gut/test.gd (plugin.cfg version="9.6.0", the Godot-4.6 release _gut-testing.md and the
// boot-smoke skill name). The harness does not vendor GUT; projects install it. Names not in the
// table (project helpers, newer GUT additions) are never judged.
export const GUT_ASSERT_ARITY = {
  assert_eq: [2, 3],
  assert_ne: [2, 3],
  assert_almost_eq: [3, 4],
  assert_almost_ne: [3, 4],
  assert_gt: [2, 3],
  assert_gte: [2, 3],
  assert_lt: [2, 3],
  assert_lte: [2, 3],
  assert_true: [1, 2],
  assert_false: [1, 2],
  assert_between: [3, 4],
  assert_not_between: [3, 4],
  assert_has: [2, 3],
  assert_does_not_have: [2, 3],
  assert_file_exists: [1, 1],
  assert_file_does_not_exist: [1, 1],
  assert_file_empty: [1, 1],
  assert_file_not_empty: [1, 1],
  assert_has_method: [2, 3],
  assert_accessors: [4, 4],
  assert_exports: [3, 3],
  assert_connected: [2, 4],
  assert_not_connected: [2, 4],
  assert_signal_emitted: [1, 3],
  assert_signal_not_emitted: [1, 3],
  assert_signal_emitted_with_parameters: [2, 4],
  assert_signal_emit_count: [2, 4],
  assert_has_signal: [2, 3],
  assert_is: [2, 3],
  assert_typeof: [2, 3],
  assert_not_typeof: [2, 3],
  assert_string_contains: [2, 3],
  assert_string_starts_with: [2, 3],
  assert_string_ends_with: [2, 3],
  assert_called: [1, 3],
  assert_not_called: [1, 3],
  assert_called_count: [2, 2],
  assert_null: [1, 2],
  assert_not_null: [1, 2],
  assert_freed: [1, 2],
  assert_not_freed: [1, 2],
  assert_no_new_orphans: [0, 1],
  assert_set_property: [4, 4],
  assert_readonly_property: [4, 4],
  assert_property_with_backing_variable: [4, 5],
  assert_property: [4, 4],
  assert_eq_deep: [2, 2],
  assert_ne_deep: [2, 2],
  assert_same: [2, 3],
  assert_not_same: [2, 3],
  assert_engine_error_count: [1, 2],
  assert_engine_error: [1, 2],
  assert_push_error_count: [1, 2],
  assert_push_error: [1, 2],
  assert_push_warning_count: [1, 2],
  assert_push_warning: [1, 2],
  assert_eq_shallow: [2, 2],
  assert_ne_shallow: [2, 2],
  assert_call_count: [3, 4],
  assert_setget: [2, 4],
};

const GD_LANGS = new Set(["gdscript", "gd", "godot"]);
const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);
const IDENT_START = /[A-Za-z_]/;
const IDENT = /\w/;

// ONE lexical scan (review fix): strings — '…', "…", '''…''', """…""", backslash escapes — and
// `#` comments are skipped as units, so neither an assert-shaped string nor a `#` inside a string can
// be mistaken for code. Returns the index just past the string that opens at `i`.
function skipString(code, i) {
  const q = code[i];
  const triple = code.startsWith(q.repeat(3), i);
  const close = triple ? q.repeat(3) : q;
  for (let j = i + close.length; j < code.length; j++) {
    if (code[j] === "\\") j++;
    else if (code.startsWith(close, j)) return j + close.length;
    else if (!triple && code[j] === "\n") return j; // unterminated: the line ends it
  }
  return code.length;
}

const skipComment = (code, i) => {
  const nl = code.indexOf("\n", i);
  return nl === -1 ? code.length : nl;
};

// The top-level arguments of the call whose `(` is at `open`: `{ args, end }`, or null when the
// parens never close. Strings, comments and nested brackets stay inside one argument.
function scanArgs(code, open) {
  const args = [];
  let depth = 0;
  let from = open + 1;
  for (let i = open + 1; i < code.length; ) {
    const c = code[i];
    if (c === '"' || c === "'") i = skipString(code, i);
    else if (c === "#") i = skipComment(code, i);
    else {
      if (OPENERS.has(c)) depth++;
      else if (CLOSERS.has(c) && depth-- === 0) {
        args.push(code.slice(from, i));
        const empty = args.length === 1 && args[0].replace(/#[^\n]*/g, "").trim() === "";
        return { args: empty ? [] : args, end: i + 1 };
      } else if (c === "," && depth === 0) {
        args.push(code.slice(from, i));
        from = i + 1;
      }
      i++;
    }
  }
  return null;
}

// Top-level comma split of an argument list (strings and nested brackets kept whole).
export function splitArgs(src) {
  return scanArgs(`(${src})`, 0)?.args ?? [];
}

export function gutArityViolations(text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  let fence = null;
  let start = 0;
  let body = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*```+\s*([\w-]*)/.exec(lines[i]);
    if (!m) {
      if (fence !== null) body.push(lines[i]);
      continue;
    }
    if (fence === null) {
      fence = m[1].toLowerCase();
      start = i + 2;
      body = [];
      continue;
    }
    if (GD_LANGS.has(fence)) out.push(...checkBlock(body.join("\n"), start));
    fence = null;
  }
  return out;
}

// A real call: an identifier in the table, not a member (`x.assert_eq`), followed by `(`.
function checkBlock(code, firstLine) {
  const out = [];
  let prev = ""; // last significant (non-space) character before the current token
  for (let i = 0; i < code.length; ) {
    const c = code[i];
    if (c === '"' || c === "'") {
      i = skipString(code, i);
      prev = '"';
    } else if (c === "#") i = skipComment(code, i);
    else if (IDENT_START.test(c)) {
      let j = i + 1;
      while (j < code.length && IDENT.test(code[j])) j++;
      const name = code.slice(i, j);
      let k = j;
      while (code[k] === " " || code[k] === "\t") k++;
      const range = GUT_ASSERT_ARITY[name];
      const call = range && prev !== "." && code[k] === "(" ? scanArgs(code, k) : null;
      if (call) {
        const n = call.args.length;
        if (n < range[0] || n > range[1]) {
          const want = range[0] === range[1] ? `${range[0]}` : `${range[0]}-${range[1]}`;
          const line = firstLine + code.slice(0, i).split("\n").length - 1;
          out.push({
            rule: "gut-assert-arity",
            line,
            fn: name,
            path: `code block line ${line}`,
            blocking: true,
            message: `${name} takes ${want} argument(s) in GUT 9.6, the plan passes ${n} — GDScript rejects the call at parse time`,
          });
        }
      }
      prev = "a";
      i = j;
    } else {
      if (!/\s/.test(c)) prev = c;
      i++;
    }
  }
  return out;
}
