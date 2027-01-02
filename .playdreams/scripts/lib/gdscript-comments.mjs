// GDScript without its comments, for every check that reads scripts as text: a `#` inside a string (a
// colour code) starts no comment, so the code after it is still checked. Pure.
// A string (triple-quoted first, an unclosed one to the end of its line), or a comment.
const STRING_OR_COMMENT =
  /"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|#.*/g;
/** Line breaks stay, so a line keeps its number. */
export const stripGdComments = (code) =>
  code.replace(STRING_OR_COMMENT, (m) => (m.startsWith("#") ? "" : m));
