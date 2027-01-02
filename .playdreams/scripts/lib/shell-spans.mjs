// Where each word of a Bash command starts and ends, so a guard can take out text that is only text
// (a commit message, a .md document, a search pattern) and still judge all the rest exactly as typed.
// Deliberately strict: whatever it cannot place for certain returns null, and the guard then judges the
// whole command as typed. That covers an open quote, a comment, a subshell, `&`, a heredoc whose
// delimiter is not quoted, and any white space or control character but a space, a tab and a line end
// (bash takes those as part of a word). Pure, no spawn, no fs.

const HEREDOC = /<<(-?)[ \t]*(['"])(\w+)\2(?=[ \t\n;|>]|$)/y;
const MESSAGE = /"\$\(cat <<(-?)[ \t]*(['"])(\w+)\2[ \t]*\n/y;
const BLANK = /[ \t]/;
const ENDS = /[ \t\n;|&<>()]/; // where bash ends an unquoted word
const ODD = /[\s\p{Cc}\p{Cf}]/u; // tested after BLANK and the line end
const MAX_WORDS = 20_000;

/**
 * The body of a quoted heredoc that starts at `from`: { end, after } or null. It ends at the first
 * line that could be the delimiter; if bash might read that line otherwise, it is not certain.
 */
function heredocBody(s, from, word, tabs) {
  for (let at = from; at <= s.length; ) {
    const stop = s.indexOf("\n", at);
    const line = s.slice(at, stop < 0 ? s.length : stop);
    if (line.trim().startsWith(word)) {
      if ((tabs ? line.replace(/^\t+/, "") : line) !== word) return null;
      return { end: at, after: at + line.length };
    }
    if (stop < 0) return null;
    at = stop + 1;
  }
  return null;
}

/** `"$(cat <<'EOF' … EOF)"` at s[i], the usual way to pass a long message: its end, or 0. */
function messageEnd(s, i) {
  MESSAGE.lastIndex = i;
  const m = MESSAGE.exec(s);
  const body = m && heredocBody(s, i + m[0].length, m[3], m[1]);
  const close = body && /^\n[ \t\n]*\)"/.exec(s.slice(body.after, body.after + 200));
  return close ? body.after + close[0].length : 0;
}

/** The quoted string at s[i]: { end, plain } (`plain`: nothing in it expands), or null when open. */
function quoted(s, i) {
  if (s[i] === "'") {
    const end = s.indexOf("'", i + 1);
    return end < 0 ? null : { end: end + 1, plain: true };
  }
  const message = messageEnd(s, i);
  if (message) return { end: message, plain: true };
  let j = i + 1;
  while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
  if (j >= s.length) return null;
  return { end: j + 1, plain: !/[$`]/.test(s.slice(i + 1, j).replace(/\\[\s\S]/g, "")) };
}

/**
 * The word at s[i], or null. `plain`: bash passes it on as it stands, as one word. `glob`: but for a
 * `*`, `?` or `[` outside quotes, which bash replaces with the file names it finds.
 */
function wordAt(s, i) {
  const word = { s: i, e: i, v: "", plain: true, glob: false };
  for (let j = i; ; word.e = j) {
    const c = s[j];
    if (c === undefined || ENDS.test(c)) return j > i ? word : null;
    if (c === "'" || c === '"') {
      const q = quoted(s, j);
      if (!q) return null;
      word.v += s.slice(j + 1, q.end - 1);
      word.plain &&= q.plain;
      j = q.end;
      continue;
    }
    if (c === "\\") {
      if (s[j + 1] === undefined || ODD.test(s[j + 1])) return null;
      word.v += s[j + 1];
      j += 2;
      continue;
    }
    if (ODD.test(c) || c === "`") return null;
    if (/[*?[]/.test(c)) word.glob = true;
    // `$x` and `$'…'`; `{a,b}` and `{1..3}`; `~` and `x=~`. A lone `{}` is only itself.
    if (c === "$" || c === "~") word.plain = false;
    if ((c === "{" || c === "}") && !/^\{\}(?:[ \t\n;]|$)/.test(s.slice(i, i + 3)))
      word.plain = false;
    word.v += c;
    j++;
  }
}

/**
 * spans(cmd) -> [{ words, redirs, heredoc, pipeIn, pipeOut }] in order, or null.
 * word: see wordAt. redirs: { op, word }. heredoc: { s, e }, always literal, or null.
 */
export function spans(cmd) {
  const s = String(cmd);
  const segs = [];
  let seg = null;
  let redir = null;
  let pending = null; // a heredoc waiting for the end of its line
  const open = (pipeIn) => {
    seg = { words: [], redirs: [], heredoc: null, pipeIn, pipeOut: false };
    segs.push(seg);
  };
  open(false);
  for (let i = 0, n = 0; i < s.length; ) {
    const from = i;
    const c = s[i];
    if (++n > MAX_WORDS) return null;
    if (BLANK.test(c)) i++;
    else if (c === "\\" && s[i + 1] === "\n") i += 2;
    else if (c === "\n") {
      if (redir) return null;
      i++;
      if (pending) {
        const body = heredocBody(s, i, pending.word, pending.tabs);
        if (!body) return null;
        pending.seg.heredoc = { s: i, e: body.end };
        i = body.after;
        pending = null;
      }
      open(false);
    } else if (c === ";" || c === "|" || c === "&") {
      const double = c !== ";" && s[i + 1] === c;
      if (redir || (c === "&" && !double) || /[;&|]/.test(s[i + (double ? 2 : 1)] ?? ""))
        return null;
      if (c === "|" && !double) seg.pipeOut = true;
      open(c === "|" && !double);
      i += double ? 2 : 1;
    } else if (s.startsWith("<<", i)) {
      HEREDOC.lastIndex = i;
      const m = HEREDOC.exec(s);
      if (!m || pending || redir) return null;
      pending = { word: m[3], tabs: m[1], seg };
      i += m[0].length;
    } else if (c === ">" || c === "<") {
      if (redir) return null;
      const m = /^(?:>>|>\||<>|>|<)/.exec(s.slice(i, i + 2));
      i += m[0].length;
      const dup = /^&(?:\d|-)(?=[ \t\n;|]|$)/.exec(s.slice(i, i + 3));
      if (dup) i += dup[0].length;
      else redir = m[0];
    } else {
      if (c === "#") return null;
      const word = wordAt(s, i); // null for `(`, `)`, `` ` `` and the odd characters
      if (!word) return null;
      i = word.e;
      if (/^\d$/.test(s.slice(word.s, word.e)) && /[<>]/.test(s[i] ?? "")) continue; // `2>`
      if (redir) seg.redirs.push({ op: redir, word });
      else seg.words.push(word);
      redir = null;
    }
    if (i <= from) return null; // always forward: never a loop that fills the memory
  }
  return pending || redir ? null : segs.filter((x) => x.words.length || x.redirs.length);
}
