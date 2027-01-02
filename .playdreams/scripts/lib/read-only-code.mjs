// Does a piece of inline code (`node -e`, `python -c`, a script on stdin) only read? For only-reads.mjs.
// By spelling, like the other shell rules: a call that writes, deletes, starts a program, loads code
// from a file or talks to the network makes it no reader. Pure, no spawn, no fs.
const MODULES = new Set(
  (
    "fs path os crypto util url assert readline zlib json sys re pathlib hashlib difflib collections " +
    "itertools glob datetime math textwrap filecmp csv io string time tomllib operator functools typing yaml toml numpy PIL"
  ).split(" "),
);
const JS =
  /write(?:File|v|Sync|\()|appendFile|WriteStream|\brm(?:Sync|dir)?\w*\s*\(|unlink|\brename|copyFile|\bcp(?:Sync)?\s*\(|link(?:Sync)?\s*\(|truncate|chmod|chown|mkd(?:ir|temp)|utimes|\bopen(?:Sync|AsBlob)?\s*\(|child_process|spawn|(?<![.\w])exec|execSync|execFile|\beval\b|\bFunction\b|\bimport\s*\(|\bfetch\b|\bWorker\b|\bvm\b|getBuiltinModule|createRequire|binding|dlopen|globalThis|\b(?:fs|process|require)\s*\[|\bbun\b|\bDeno\b|\)\s*\[|\[\s*["'`][^\]]*\+/i;
const PY =
  /\bos\.(?!path\b|listdir\b|walk\b|environ\b|stat\b|getcwd\b|sep\b|scandir\b|linesep\b)|write_(?:text|bytes)|\.(?:write|writelines|unlink|rmdir|rename|touch|mkdir|symlink_to|hardlink_to|chmod|open|extractall)\s*\(|\.replace\(\s*[^,()]*\)|shutil|subprocess|importlib|__\w+__|getattr|\bexec\b|\beval\b|compile\s*\(\s*open|\bopen\b(?!\s*\()/;
const LOADS =
  /\brequire\s*\(\s*([^)]*)\)|\bfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']/gm;
const PY_IMPORT = /(?:^|[;\n])\s*(?:import\s+([\w., ]+)|from\s+([\w.]+)\s+import\s+([\w, *()]+))/g;
const bare = (m) =>
  m
    .trim()
    .replace(/^node:/, "")
    .split(/[./]/)[0];

function pythonReads(code) {
  const text = code.replace(/\bsys\.std(?:out|err)\.write\s*\(/g, "print(");
  if (PY.test(text)) return false;
  // `open(x)` and `open(x, 'r')`; any other second argument may write.
  for (const m of text.matchAll(/\bopen\s*\(((?:[^()]|\([^()]*\))*)\)?/g)) {
    const mode = m[1].replace(/\b(?:encoding|errors|newline)\s*=\s*[^,]+/g, "").split(",");
    const rest = mode.slice(1).filter((a) => a.trim());
    if (rest.some((a) => !/^\s*(?:mode\s*=\s*)?["']r?[bt]?["']\s*$/.test(a))) return false;
  }
  for (const [, list, from, names] of text.matchAll(PY_IMPORT)) {
    const from1 = (list ?? from).split(",").map((m) => bare(m.trim().split(/\s+/)[0]));
    if (!from1.every((m) => MODULES.has(m))) return false;
    if (
      from &&
      bare(from) === "os" &&
      /\b(?!path\b|listdir\b|walk\b|environ\b|stat\b)\w/.test(names)
    )
      return false;
  }
  return true;
}

function scriptReads(code) {
  const text = code.replace(/\bprocess\.std(?:out|err)\.write\s*\(/g, "print(");
  if (JS.test(text)) return false;
  for (const m of text.matchAll(LOADS)) {
    const name =
      m[1] === undefined ? (m[2] ?? m[3]) : /^\s*(["'`])([\w:/-]+)\1\s*$/.exec(m[1])?.[2];
    if (!name || !MODULES.has(bare(name))) return false;
  }
  return true;
}

/** `language`: "python" or "js". */
export const codeOnlyReads = (code, language) =>
  language === "python" ? pythonReads(String(code)) : scriptReads(String(code));
