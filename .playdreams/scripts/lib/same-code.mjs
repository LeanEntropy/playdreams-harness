// Do two versions of a file differ only in layout (indentation, blank lines, spaces between words of
// code)? Then an update may take the new one without asking. Spaces inside a text are content:
// "A  B" is not "A B". When in doubt the answer is no.

const TICK_IN_TEXT = /(["'])(?:(?!\1).)*`(?:(?!\1).)*\1/;

// The lines that count, or null when it can't be told where a template text starts and ends.
function codeLines(text) {
  const out = [];
  let inTemplate = false;
  for (const line of String(text)
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)) {
    if (TICK_IN_TEXT.test(line)) return null;
    const flips = (line.replace(/\\./g, "").match(/`/g) ?? []).length % 2 === 1;
    if (inTemplate) out.push(`|${line}`);
    else if (flips) out.push(line.trimStart());
    else if (/["'`/]/.test(line)) out.push(line.trim());
    else if (line.trim()) out.push(line.trim().replace(/\s+/g, " "));
    if (flips) inTemplate = !inTemplate;
  }
  return inTemplate ? null : out.join("\n");
}

export function sameCode(ours, theirs, rel) {
  if (/\.json$/.test(rel))
    try {
      return JSON.stringify(JSON.parse(ours)) === JSON.stringify(JSON.parse(theirs));
    } catch {
      return false;
    }
  if (!/\.mjs$/.test(rel)) return false; // in .md and .gd the indentation is meaning
  const a = codeLines(ours);
  return a !== null && a === codeLines(theirs);
}
