// Quoted spans, heredoc bodies and backtick substitutions for codex-exec-scan.mjs (split out for the
// line cap). A circular import by design: every binding is used only at call time.
import { BASH, CMD, PS, parse, SUBST, scan } from "./codex-exec-scan.mjs";

export function readHeredocs(s, i, pending) {
  for (const h of pending) {
    let body = "";
    while (i < s.length) {
      const nl = s.indexOf("\n", i);
      const end = nl === -1 ? s.length : nl;
      const line = s.slice(i, end).replace(/\r$/, "");
      i = end + 1;
      if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim) break;
      body += `${line}\n`;
    }
    h.owner.heredoc = (h.owner.heredoc ?? "") + body;
    if (h.expand) expandInto(body, BASH, h.out);
  }
  pending.length = 0;
  return i;
}

/** The $(…)/`…` substitutions of an expanding string body, scanned as commands. */
export function expandInto(body, d, out) {
  dquote(`${body}\u0000`, 0, d, out, "\u0000");
}

/**
 * Scan a double-quoted span starting at `i` (after the opening quote) to `term`; returns
 * [text, nextIndex, hadSubst]. Substitutions inside are parsed into `out`.
 */
export function dquote(s, i, d, out, term = '"') {
  let text = "";
  let subst = null;
  while (i < s.length) {
    if (s.startsWith(term, i)) return [text, i + term.length, subst];
    const ch = s[i];
    if (d === BASH && ch === "\\" && i + 1 < s.length) {
      text += '$`"\\\n'.includes(s[i + 1]) ? s[i + 1] : `\\${s[i + 1]}`;
      i += 2;
    } else if (d === PS && ch === "`" && i + 1 < s.length) {
      text += s[i + 1];
      i += 2;
    } else if (d === PS && ch === '"' && s[i + 1] === '"' && term === '"') {
      text += '"';
      i += 2;
    } else if (d !== CMD && ch === "$" && s[i + 1] === "(") {
      const inner = [];
      i = parse(s, i + 2, d, ")", inner);
      out.push(...inner);
      subst = inner;
      text += SUBST;
    } else if (d === BASH && ch === "`") {
      const j = closingTick(s, i + 1);
      const inner = scan(s.slice(i + 1, j), BASH);
      out.push(...inner);
      subst = inner;
      text += SUBST;
      i = j + 1;
    } else {
      text += ch;
      i++;
    }
  }
  return [text, i, subst];
}

export function closingTick(s, i) {
  while (i < s.length && s[i] !== "`") i += s[i] === "\\" ? 2 : 1;
  return Math.min(i, s.length);
}
