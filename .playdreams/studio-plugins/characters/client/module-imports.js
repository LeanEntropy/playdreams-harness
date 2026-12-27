// Which modules a JavaScript file imports, for a clear message before it runs. Comments, strings,
// templates and regular expressions are told apart the way a JavaScript reader does, with one guess:
// a slash after ")" or "}". This is no protection: the frame's own policy is (stage-frame.js).
const BEFORE_REGEX = /(?:^|[^\w$.])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;
const CONDITION = /(?:^|[^\w$.])(?:if|while|for|with)$/;

/**
 * For every place in the source, the end of a regular expression literal that goes on from there, or
 * 0 when the line ends first (then the slash was a division). Filled once, from the back: a search from
 * each slash would read a line with many slashes again and again.
 */
function regexEnds(source) {
  const end = new Uint32Array(source.length+2), inGroup = new Uint32Array(source.length+2);
  for (let i = source.length-1; i>=0; i--) {
    const char = source[i];
    if (char==="\n") continue;
    const next = char==="\\" ? i+2 : i+1;
    end[i] = char==="/" ? next : char==="[" ? inGroup[next] : end[next];
    inGroup[i] = char==="]" ? end[next] : inGroup[next];
  }
  return end;
}

/** The source at its own length and line breaks, with only code left. A string keeps its quotes. */
export function codeOnly(source) {
  const out = [...Array(source.length)], round = [], curly = [];
  let i = 0, code = "", condition = false, ends = null;
  const blank = to=>{ for (; i<to && i<source.length; i++) out[i] = source[i]==="\n" ? "\n" : " "; };
  const keep = ()=>{ out[i] = source[i]; if (!/\s/.test(source[i])) code = code.slice(-24)+source[i]; else if (/[\w$]$/.test(code)) code += " "; i++; };
  function template() {
    // From inside a template to its end, or to the next ${.
    while (i<source.length) {
      if (source[i]==="\\") blank(i+2);
      else if (source[i]==="`") return void keep();
      else if (source.startsWith("${",i)) { curly.push("template"); blank(i+2); code = "("; return; }
      else blank(i+1);
    }
  }
  while (i<source.length) {
    const char = source[i], last = code.trimEnd();
    if (source.startsWith("//",i)) {
      const end = source.indexOf("\n",i);
      blank(end<0 ? source.length : end);
    } else if (source.startsWith("/*",i)) {
      const end = source.indexOf("*/",i+2);
      blank(end<0 ? source.length : end+2);
    } else if (char==='"' || char==="'") {
      keep();
      while (i<source.length && source[i]!==char && source[i]!=="\n") blank(i+(source[i]==="\\" ? 2 : 1));
      if (source[i]===char) keep();
    } else if (char==="`") {
      keep();
      template();
    } else if (char==="/") {
      const value = /(?:[\w$)\]"'`]|\+\+|--)$/.test(last) && !BEFORE_REGEX.test(last) && !(last.endsWith(")") && condition);
      const end = value ? 0 : (ends ??= regexEnds(source))[i+1];
      if (end) { blank(end); code += ")"; condition = false; }
      else keep();
    } else {
      if (char==="(") round.push(CONDITION.test(last));
      if (char===")") condition = round.pop() ?? false;
      if (char==="{") curly.push("block");
      if (char==="}" && curly.pop()==="template") { blank(i+1); template(); }
      else keep();
    }
  }
  return out.join("");
}

/** Every static import: its name, and where the quoted name stands in the source. */
export function importsIn(source) {
  const code = codeOnly(source);
  return [...code.matchAll(/(?:^|[^\w$.])(?:from|import)\s*((["'])[^"'\n]*\2)/g)].map(match=>{
    const end = match.index+match[0].length, start = end-match[1].length;
    return {name:source.slice(start+1,end-1),start,end};
  });
}
