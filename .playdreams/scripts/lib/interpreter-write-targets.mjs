// Write targets of an INTERPRETER one-liner (insights A12b): `python -c "…"`, `node -e|-p|--eval
// "…"`, `deno|bun eval`, and stdin scripts (`python - <<EOF`, `node - <<EOF`). bash-io-targets sees
// redirects and heredoc targets; this sees the code an interpreter is handed inline.
//
// SPELLING-BASED, like every shell rule in the ownership guard: the script must carry a WRITE call
// (open(...,'w'|'a'|'x'), write_text/write_bytes, writeFileSync/appendFile/copyFile/rename/…,
// shutil.copy/move, os.replace/rename) and the path must be a quoted LITERAL that looks like a path
// (has a `/` or a file extension). Then EVERY such literal in the script is returned — the guard
// judges each, so a read-from + write-to pair is refused if either side is another track's file
// (conservative: a persona that needs another track's file asks for it).
//
// BEST-EFFORT AND ADVISORY. Literals the script itself glues together are folded first —
// `'a/' + 'b.gd'`, `os.path.join('a', 'b.gd')` / `path.join(…)`, `Path('a') / 'b.gd'` — and judged
// as the path they build. A path COMPUTED at runtime (decoded, read from argv/env, built from a
// non-literal) is NOT caught, and the guard does not fail closed on it: refusing every non-literal
// write target would block ordinary scratch one-liners. A known gap, pinned by a test.
const ONE_LINER =
  /\b(?:python[\d.]*|py|node|bun|deno)(?:\.exe)?\s+(?:[^\s|;&]+\s+)*?(?:-c|-e|-p|--eval|--print|eval)\s+(?:"((?:\\[\s\S]|[^"\\])*)"|'([^']*)')/gi;
const STDIN_SCRIPT =
  /\b(?:python[\d.]*|py|node|bun|deno)(?:\.exe)?\s+(?:[^\s|;&<]+\s+)*?-\s*<<-?\s*(["']?)(\w+)\1[^\n]*\n([\s\S]*?)\n\s*\2\s*(?:\n|$)/gi;
// ONE definition of the write calls: WRITE_CALL (does the script write?) and scriptCertain (are
// all its paths literals?) are both built from these lists.
const FS_ONE = [
  "writeFile",
  "appendFile",
  "rm",
  "unlink",
  "truncate",
  "createWriteStream",
  "mkdir",
];
const FS_TWO = ["copyFile", "rename", "cp", "symlink"];
const PY_ONE = ["os\\.remove", "os\\.unlink"];
const PY_TWO = ["shutil\\.(?:copy\\w*|move)", "os\\.(?:replace|rename)"];
const fsCall = (names) => `\\b(?:${names.join("|")})(?:Sync)?\\s*\\(`;
const pyCall = (names) => `\\b(?:${names.join("|")})\\s*\\(`;
const WRITE_CALL = new RegExp(
  [
    String.raw`\bopen\s*\([^)]*,\s*(?:mode\s*=\s*)?["'][^"']*[wax+]`,
    String.raw`\bwrite_(?:text|bytes)\s*\(`,
    fsCall([...FS_ONE, ...FS_TWO]),
    pyCall([...PY_ONE, ...PY_TWO]),
  ].join("|"),
);
const LITERAL = /(?:\\?["'])([^"'\\\s]+?)(?:\\?["'])/g;
const PATHY = (s) => /^[\w.@~-][\w./@+~-]*$/.test(s) && (s.includes("/") || /\.\w{1,6}$/.test(s));

// One string literal (no escapes inside); the fold rules below rewrite glued literals into one.
const L = String.raw`(["'])([^"'\\\n]*)\1`;
const L2 = String.raw`(["'])([^"'\\\n]*)\3`;
const CONCAT = new RegExp(`${L}\\s*\\+\\s*${L2}`, "g");
const PATHLIB = new RegExp(`Path\\(\\s*${L}\\s*\\)\\s*/\\s*${L2}`, "g");
const JOIN =
  /\b[\w$]+(?:\.[\w$]+)*\.join\(\s*((?:["'][^"'\\\n]*["']\s*,\s*)+["'][^"'\\\n]*["'])\s*\)/g;
function fold(code) {
  let prev;
  let s = code;
  do {
    prev = s;
    s = s
      .replace(CONCAT, (_m, _q, a, _q2, b) => `"${a}${b}"`)
      .replace(PATHLIB, (_m, _q, a, _q2, b) => `Path("${a}/${b}")`)
      .replace(JOIN, (_m, args) => {
        const parts = [...args.matchAll(/["']([^"'\\\n]*)["']/g)].map((p) => p[1]);
        return `"${parts.join("/")}"`;
      });
  } while (s !== prev);
  return s;
}

// Inline code that can write, delete, spawn or load code (M3). Code with none of these only reads.
// The brief's list, plus the Python/Node spellings the guards' tests name (os.system, getattr, …),
// and the deleters / dynamic loaders that reach os without `os.` (importlib.import_module('os')
// .remove, `from os import remove`, Ruby File.delete, Deno.removeSync).
export const WRITE_CAPABLE =
  /write|append|rename|copy|cp\(|rm|unlink|remove|delete|open\w*\(|spawn|exec|fork|child_process|eval|Function|import\(|import_module|importlib|\[['"`]|process\.binding|system|popen|subprocess|os\.|shutil|replace|link|truncate|chmod|chown|touch|mkdir|getattr|__import__|_load|getBuiltinModule|Worker|vm\.|dump|[=(,]\s*open\s*(?!\()/;
export const writeCapable = (code) => WRITE_CAPABLE.test(String(code ?? ""));

export function interpreterScripts(cmd) {
  const out = [];
  for (const m of cmd.matchAll(ONE_LINER))
    out.push(fold(m[1] !== undefined ? m[1].replace(/\\"/g, '"') : (m[2] ?? "")));
  for (const m of cmd.matchAll(STDIN_SCRIPT)) out.push(fold(m[3]));
  return out;
}

/** The command without its inline scripts, and those scripts. */
export const splitScripts = (cmd) => ({
  rest: String(cmd).replace(ONE_LINER, " _ ").replace(STDIN_SCRIPT, " _\n"),
  scripts: interpreterScripts(String(cmd)),
});

export function interpreterWriteTargets(cmd) {
  const targets = [];
  for (const code of interpreterScripts(String(cmd ?? ""))) {
    if (!WRITE_CALL.test(code)) continue;
    for (const m of code.matchAll(LITERAL))
      if (PATHY(m[1]) && !targets.includes(m[1])) targets.push(m[1]);
  }
  return targets;
}
