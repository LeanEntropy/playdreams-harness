// Files a git or gh command takes in as a text: a commit message or template, the body of a pull
// request, an issue, a comment or a release, and the values `gh secret set` sends. For
// secret-operands.mjs. Pure, no fs.

const GIT_GLOBAL =
  /^(?:-[Cc]|--(?:git-dir|work-tree|namespace|config-env|super-prefix|attr-source))$/;
/** `git -C dir -c a=b show x` → { config: ["a=b"], sub: "show", args: ["x"] }. */
export function gitCommand(ops) {
  const config = [];
  let k = 0;
  for (; ops[k]?.startsWith("-"); k++) {
    if (!GIT_GLOBAL.test(ops[k])) continue;
    if (ops[k] === "-c") config.push(ops[k + 1] ?? "");
    k++;
  }
  return { config, sub: ops[k] ?? "", args: ops.slice(k + 1) };
}

/** `gh -R o/r pr create x` → { noun, act, args }: as gh itself, an option before them takes a value. */
export function ghCommand(ops) {
  const at = [];
  for (let i = 0; i < ops.length && at.length < 2; i++) {
    if (!ops[i].startsWith("-")) at.push(i);
    else if (/^(?:-[^-]|--[^=]+)$/.test(ops[i])) i++;
  }
  const [noun = "", act = ""] = at.map((i) => ops[i]);
  return { noun, act, args: ops.filter((_v, i) => !at.includes(i)) };
}

// Short options. file: takes a file; value: takes another value, glued on or as the next word;
// glued: takes one only when glued on (`-S<key>`), so the rest of that word is never an option.
const GIT = {
  commit: { file: "Ft", value: "mCc", glued: "Su", long: /^--(?:fi(?:le?)?|te[a-z]*)$/ },
  tag: { file: "F", value: "mu", glued: "n", long: /^--fi(?:le?)?$/ },
  merge: { file: "F", value: "msX", glued: "S", long: /^--fi(?:le?)?$/ },
  notes: { file: "F", value: "mCc", glued: "", long: /^--fi(?:le?)?$/ },
};
const GH_LONG = /^--(?:body|notes)-file$/;
const PR_NEW = { file: "FT", value: "aBbHlmprtR", long: /^--(?:body-file|template)$/ };
const ISSUE_NEW = { file: "F", value: "abmlptTR", long: GH_LONG };
const RELEASE = { file: "F", value: "ntR", long: GH_LONG };
const VALUES = { file: "f", value: "abeorvR", long: /^--env-file$/ }; // every line of a .env is sent
const GH = {
  "pr create": PR_NEW,
  "pr new": PR_NEW,
  "pr edit": { file: "F", value: "BbmtR", long: GH_LONG },
  "pr comment": { file: "F", value: "bR", long: GH_LONG },
  "pr review": { file: "F", value: "bR", long: GH_LONG },
  "pr merge": { file: "F", value: "AbtR", long: GH_LONG },
  "pr revert": { file: "F", value: "btR", long: GH_LONG },
  "issue create": ISSUE_NEW,
  "issue new": ISSUE_NEW,
  "issue comment": { file: "F", value: "bR", long: GH_LONG },
  "issue edit": { file: "F", value: "bmtR", long: GH_LONG },
  "release create": RELEASE,
  "release new": RELEASE,
  "release edit": RELEASE,
  "secret set": VALUES,
  "variable set": VALUES,
};

/** The files `args` names with the options of `spec`. `eq`: gh reads `-F=x` as `-F x`. */
function filesOf(args, spec, eq) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const v = args[i];
    // `--message -- -t f`: there the `--` is the message, not the end of the options.
    if (v === "--" && !/^--[^=]+$/.test(args[i - 1] ?? "")) break;
    const [, name, value] = /^(--[\w-]+)(?:=(.*))?$/s.exec(v) ?? [];
    if (name) {
      if (spec.long.test(name)) out.push(value ?? args[++i]);
      continue;
    }
    if (!/^-[^-]/.test(v)) continue;
    for (let k = 1; k < v.length; k++) {
      const file = spec.file.includes(v[k]);
      const rest = v.slice(k + 1);
      if (file || spec.value.includes(v[k])) {
        const given = rest ? rest.slice(eq && rest[0] === "=" ? 1 : 0) : args[++i];
        if (file) out.push(given);
        break;
      }
      if (spec.glued?.includes(v[k]) || (eq && rest[0] === "=")) break;
    }
  }
  return out.filter(Boolean);
}

const TEMPLATE = /^commit\.template$/i;
/** `git config commit.template FILE`: every later commit takes the file in. */
const configured = (args) => {
  const at = args.findIndex((v) => TEMPLATE.test(v));
  return at >= 0 && args[at + 1] ? [args[at + 1]] : [];
};

/** The files `verb ops` reads as such a text. */
export function messageFiles(verb, ops) {
  if (verb === "git") {
    const { config, sub, args } = gitCommand(ops);
    const set = config
      .map((v) => /^([^=]*)=(.*)$/s.exec(v) ?? [])
      .filter((m) => TEMPLATE.test(m[1]));
    const files = set.map((m) => m[2]);
    if (sub === "config") return [...files, ...configured(args)];
    return Object.hasOwn(GIT, sub) ? [...files, ...filesOf(args, GIT[sub], false)] : files;
  }
  if (verb !== "gh") return [];
  const { noun, act, args } = ghCommand(ops);
  const spec = `${noun} ${act}`;
  return Object.hasOwn(GH, spec) ? filesOf(args, GH[spec], true) : [];
}
