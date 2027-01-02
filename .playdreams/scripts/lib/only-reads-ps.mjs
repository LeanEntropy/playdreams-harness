// Does a whole PowerShell command only read? The PowerShell half of only-reads.mjs: every command in it,
// the ones in script blocks and `$(…)` included, must be a known reader or write to a scratch folder,
// and every method it calls a known one. Pure, no spawn, no fs.
import { bashOnlyReads, closing } from "./only-reads.mjs";
import { ENV_GLOB } from "./shell-plain-form.mjs";

const list = (s) => new Set(s.trim().split(/\s+/));
const CMDLETS = list(
  "compare-object diff foreach-object foreach % where-object where ? select-object select sort-object sort " +
    "group-object group measure-object measure format-table ft format-list fl format-wide out-string " +
    "out-host out-null write-output write-host echo get-content gc cat type get-item gi get-childitem gci " +
    "ls dir get-filehash test-path resolve-path split-path join-path convert-path get-location pwd " +
    "set-location cd push-location pop-location get-process gps ps get-service get-date get-command " +
    "get-ciminstance gcim get-wmiobject gwmi select-string sls convertfrom-json convertto-json " +
    "convertfrom-csv import-csv get-member gm get-unique get-variable get-random new-timespan " +
    "start-sleep tasklist findstr where.exe out-default write-verbose write-warning new-object",
);
const KEYWORDS =
  /^(?:if|elseif|else|foreach|for|while|do|until|switch|try|catch|finally|return|in|begin|process|end|break|continue)(?![\w-])\s*/i;
// `… | ForEach-Object Delete` calls the method; a property's name only reads.
const EACH = /^(?:foreach-object|foreach|%)\s+(?:-membername\s+)?([a-z]\w*)/i;
const CHANGES =
  /^(?:delete|kill\w*|moveto|copyto|stop|start|pause|continue|close\w*|terminate|create\w*|encrypt|decrypt|replace|remove\w*|clear|invoke\w*|write\w*|append\w*|set\w+)$/i;
// `[type]::new(…)`: a list, a text or a value; a stream would open a file.
const NEW = /\[([\w.]+)(?:\[[\w.,[\]]*\])?\]::new\s*\(/gi;
const VALUES =
  /^(?:system\.)?(?:(?:collections|text)\.[\w.]+|regex|datetime|datetimeoffset|timespan|version|uri|guid|string|decimal|psobject)$/i;
const METHODS =
  /^(?:replace|trim\w*|split|substring|tostring|tolower\w*|toupper\w*|contains\w*|startswith|endswith|indexof|lastindexof|equals|getenumerator|add|adddays|round|floor|ceiling|max|min|abs|format|join|isnullor\w+|combine|getfilename\w*|getdirectoryname|getextension|getfullpath|gettemppath|readalltext|readalllines|readallbytes|exists|parse|tryparse|padleft|padright|count|where|foreach|new|gettype|compareto|sequenceequal|getrelativepath)$/i;
const SCRATCH =
  /^(?:\$env:(?:TEMP|TMP)[\\/]|[A-Za-z]:[\\/]Users[\\/][^\\/]+[\\/]AppData[\\/]Local[\\/]Temp[\\/])/i;
const WRITERS =
  /^(?:out-file|set-content|add-content|tee-object|copy-item|cp|copy|new-item|ni|remove-item|rm|mkdir|md)$/i;

/** Strings out of the way: { text, strings, subs }. A string becomes `§n§`. null: not understood. */
function lift(s) {
  const strings = [];
  const subs = [];
  let text = "";
  const keep = (v) => {
    strings.push(v);
    text += `§${strings.length - 1}§`;
  };
  for (let i = 0; i < s.length; ) {
    const here = /^@(['"])\r?\n([\s\S]*?)\r?\n\1@/.exec(s.slice(i));
    if (here) {
      if (here[1] === '"' && here[2].includes("$(")) return null;
      keep(here[2]);
      i += here[0].length;
    } else if (s[i] === "'" || s[i] === '"') {
      const quote = s[i];
      let v = "";
      for (i++; ; i++) {
        if (i >= s.length) return null;
        if (s[i] === quote && s[i + 1] !== quote) break;
        if (s[i] === quote) i++;
        if (quote === '"' && s[i] === "`") v += s[i++];
        else if (quote === '"' && s.startsWith("$(", i)) {
          const end = closing(s, i + 2, true);
          if (end < 0) return null;
          subs.push(s.slice(i + 2, end - 1));
          i = end - 1;
          v += "_";
          continue;
        }
        v += s[i] ?? "";
      }
      i++;
      keep(v);
    } else if (s[i] === "#" && /(?:^|[\s;|{(])$/.test(text)) {
      const end = s.indexOf("\n", i);
      i = end < 0 ? s.length : end;
    } else text += s[i++];
  }
  return { text: text.replace(/`\r?\n/g, " "), strings, subs };
}

function commandReads(part, strings, vars) {
  const full = (v) => v.replace(/§(\d+)§/g, (_, n) => strings[n]);
  const w = part.match(/[^\s,]+/g) ?? [];
  const name = w[0].toLowerCase().replace(/\.exe$/, "");
  if (name === "new-object")
    return /^(?:-typename)?\s*(?:system\.)?(?:collections|text)\./i.test(w[1] ?? "");
  if (CMDLETS.has(name)) return !w.some((v) => /^(?:-o|--.+)$/.test(v)); // the program of that name
  if (WRITERS.test(name)) {
    const at = w.findIndex((v) => /^-(?:destination|filepath|path|literalpath)$/i.test(v));
    const copies = /^(?:copy-item|cp|copy)$/.test(name);
    const dest = copies && w.findIndex((v) => /^-destination$/i.test(v));
    const named = copies ? dest : at;
    const plain = w
      .slice(1)
      .filter((v, i) => !v.startsWith("-") && !/^-(?:itemtype|encoding|value)$/i.test(w[i]));
    const path = named > 0 ? w[named + 1] : copies ? plain[1] : plain[0];
    const value = full(path ?? "").replace(
      /^\$(\w+)/,
      (all, v) => vars.get(v.toLowerCase()) ?? all,
    );
    return SCRATCH.test(value) && !value.includes("..");
  }
  // A program: the same words, judged as the other shell judges them.
  if (
    !/^(?:git|jq|node|python3?|py|rg|grep|wc|head|tail|du|stat|sha256sum|md5sum|file|awk|sed)$/.test(
      name,
    )
  )
    return false;
  const quote = (v) => `'${full(v).replaceAll("'", "_")}'`;
  return bashOnlyReads(w.map((v, i) => (i ? quote(v) : name)).join(" "));
}

export function psOnlyReads(command, depth = 0) {
  const lifted = depth < 12 && lift(String(command));
  if (!lifted) return false;
  const { strings, subs } = lifted;
  if (lifted.text.includes("`")) return false; // bash's substitution, or an escape
  let text = lifted.text.replace(/[*\d]?>{1,2}\s*(?:\$null\b|&1)/gi, " ");
  if (/>/.test(text) || /<#|\bfunction\b|\bparam\b/i.test(text)) return false;
  // A call through `&` or `.` runs whatever stands there.
  if (/(?:^|[\s;|({])&(?!&)|(?:^|[;|({\n])\s*\.\s/.test(text.replaceAll("&&", ";"))) return false;
  if (/\$env:\w+\s*[+]?=(?!=)/i.test(text)) return false;
  for (const [, name] of text.matchAll(/(?:\.|::)\s*([\w§]+)\s*\(/g))
    if (!METHODS.test(name)) return false;
  const made = [...text.matchAll(NEW)];
  if (made.length !== text.match(/::\s*new\s*\(/gi)?.length && /::\s*new\s*\(/i.test(text))
    return false;
  if (made.some(([, type]) => !VALUES.test(type))) return false;
  const vars = new Map();
  for (const [, name, n] of text.matchAll(/\$(\w+)\s*=\s*§(\d+)§\s*(?=[;\n]|$)/g))
    vars.set(name.toLowerCase(), vars.has(name.toLowerCase()) ? "?" : strings[n]);
  text = text.replace(/\[[\w.]+(?:\[\])?\]/g, " $type"); // `[math]`, `[pscustomobject]`
  for (let part of text.split(/&&|\|\||[;|{}()\n\r]/)) {
    part = part.trim();
    const member = EACH.exec(part)?.[1];
    if (member && CHANGES.test(member)) return false;
    if (member) continue;
    for (let prev = null; prev !== part; ) {
      prev = part;
      part = part
        .replace(KEYWORDS, "")
        .replace(/^(?:\$[\w:]+(?:\.\w+)*|[A-Za-z]\w*|§\d+§)\s*[+-]?=\s*/, "")
        .trim();
    }
    // A value, an operator, a parameter or a property after a bracket.
    if (/^\.+[\\/]/.test(part)) return false; // a script of the project
    if (!part || /^(?:[$§@\d.,:*/%+[\]!=]|-)/.test(part)) {
      if (!/^%\s*$/.test(part) && /^%\s+\S/.test(part) && !/^%\s*[$\d]/.test(part)) return false;
      continue;
    }
    if (!commandReads(part, strings, vars)) return false;
  }
  return subs.every((s) => psOnlyReads(s, depth + 1));
}
/** The verdict for either shell. `cwd`: the project, which is never a scratch folder. */
export const onlyReads = (command, { ps = false, cwd = null } = {}) => {
  if (ENV_GLOB.test(command)) return false;
  return ps ? psOnlyReads(command) : bashOnlyReads(command, { ps: psOnlyReads, cwd });
};
