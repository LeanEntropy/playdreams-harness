// The files a piece of inline Python or JavaScript writes, copies onto, moves or deletes, by the place of
// the path in the call: what it only reads or imports is not one of them. Literals and a name given one
// earlier (`p = 'a.mjs'; open(p, 'w')`); a path built at runtime is not seen. Pure.
import { interpreterScripts } from "./interpreter-write-targets.mjs";

const ARG = String.raw`((?:[\w.]*Path\(\s*)?["'][^"'\n]*["']|[A-Za-z_]\w*)`;
const INNER = String.raw`(?:[^()]|\((?:[^()]|\([^()]*\))*\)){0,400}?`;
const FIRST = [
  // the file is the first argument
  String.raw`\b(?:writeFile|appendFile|rm|unlink|truncate|createWriteStream|rename|move)(?:Sync)?\(\s*${ARG}`,
  String.raw`\bos\.(?:remove|unlink|replace)\(\s*${ARG}`,
  String.raw`\bshutil\.rmtree\(\s*${ARG}`,
  String.raw`\bopen(?:Sync)?\(\s*${ARG}\s*,\s*(?:mode\s*=\s*)?["'][^"'\n]*[wax+]`,
  String.raw`${ARG}\s*\)?\.(?:write_text|write_bytes|unlink|rename)\(`,
];
const SECOND = String.raw`\b(?:copyFile|cp|rename|symlink|copy\w*|move|os\.replace)(?:Sync)?\(${INNER},\s*${ARG}\s*[,)]`;
const CALLS = [...FIRST, SECOND].map((s) => new RegExp(s, "g"));

export function codeWrites(cmd) {
  const out = [];
  for (const code of interpreterScripts(String(cmd ?? "")))
    for (const re of CALLS)
      for (const { 1: arg, index } of code.matchAll(re)) {
        const literal = /["']([^"'\n]*)["']$/.exec(arg)?.[1];
        if (literal !== undefined) out.push(literal);
        else {
          // The last value it was given before this call.
          const set = `\\b${arg}\\s*=\\s*(?:[\\w.]*Path\\(\\s*)?["']([^"'\\n]*)["']`;
          const last = [...code.slice(0, index).matchAll(new RegExp(set, "g"))].at(-1);
          if (last) out.push(last[1]);
        }
      }
  return out;
}
