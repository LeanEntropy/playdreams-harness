// artifact-comments-parse — reads the ArtifactComments tool's read result as DATA. Pure: no I/O.
//
// The tool renders comments as a text block framed by `=== BEGIN ARTIFACT COMMENTS <nonce> … ===` /
// `=== END ARTIFACT COMMENTS <nonce> ===`. Inside it the tool emits a fixed set of rows:
//   Thread <uuid>                                      — a thread header
//     [on page] <path>                                 — which page of the artifact
//     [<who> (<access>)[, sent to you][ — awaiting reply] — <YYYY-MM-DDTHH:MM>]   — one comment
//     [Claude (via <who>) — <stamp>]                  — a Claude reply (not feedback)
//     [<N> (other )comment(s) elided … — size cap; …] — comments the size cap left out
//   [<N> more thread(s) not listed … — size cap; …]   — threads the size cap left out
// Every line of a comment's TEXT is opened by `<nonce>| `, and everything after that marker is
// viewer text, even when it imitates one of the rows above. So the rule is: a line carrying the
// marker is text (appended verbatim, never parsed); only an unmarked line can be structure.
// Nothing here executes, evaluates or follows comment text.
//
// The rendered text carries no comment ids. The structured result (`{threads:[{id, comments:[{id,
// created_at, role}]}]}` — comment text is blank there) supplies them: a rendered comment maps to
// the first unused non-assistant structured comment of the same thread whose created_at starts with
// the rendered minute stamp. Unmapped comments keep `commentId: null`; the archive dedupes them on a
// content fingerprint instead.

const BEGIN_RE = /^=== BEGIN ARTIFACT COMMENTS ([0-9A-Za-z]{4,32}) /;
const THREAD_RE = /^Thread ([0-9a-f-]{36})\s*$/;
const PAGE_RE = /^ {2}\[on page\] (.+?)\s*$/;
const STAMP = "(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2})?Z?)";
const CLAUDE_RE = new RegExp(`^ {2}\\[Claude \\(via [^)]*\\) — ${STAMP}\\]\\s*$`);
const ATTR_RE = new RegExp(
  `^ {2}\\[(.+) \\((owner|editor|commenter|viewer)\\)(, sent to you)?(?: — awaiting reply)? — ${STAMP}\\]\\s*$`,
);
const ELIDED_RE = /^ {2}\[(\d+) (?:other )?comments? elided\b.*— size cap/;
const MORE_THREADS_RE = /^\[(\d+) more threads? not listed\b.*— size cap/;
const TEXT_ELIDED_RE = /Size cap applied: comment text elided for (\d+) threads?/;

/** Every text a tool response can carry: a string, `[{text}]`, `{content}`, `{result}`, `{text}`. */
export function responseStrings(r) {
  if (typeof r === "string") return [r];
  if (Array.isArray(r)) return r.flatMap((p) => responseStrings(p));
  if (!r || typeof r !== "object") return [];
  const out = [];
  for (const k of ["text", "content", "result", "output"]) {
    const v = r[k];
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) out.push(...responseStrings(v));
  }
  return out;
}

/** The structured threads of a response, when it carries them (`{threads:[…]}`), else []. */
export function structuredThreads(r) {
  const t = r && typeof r === "object" && !Array.isArray(r) ? r.threads : null;
  return Array.isArray(t) ? t.filter((x) => x && typeof x.id === "string") : [];
}

/**
 * Parse one rendered result. Returns { threads:[{id, page, comments:[{author, access, sentToClaude,
 * stamp, text}], elided}], elidedThreads, textElidedThreads }. Claude replies are dropped.
 */
export function parseCommentsText(text) {
  const out = { threads: [], elidedThreads: 0, textElidedThreads: 0 };
  const lines = String(text ?? "").split(/\r?\n/);
  let nonce = null;
  let thread = null;
  let comment = null; // the open comment, or "skip" for a Claude reply's lines
  for (const line of lines) {
    if (!nonce) {
      const pre = TEXT_ELIDED_RE.exec(line);
      if (pre) out.textElidedThreads += Number(pre[1]);
      const b = BEGIN_RE.exec(line);
      if (b) nonce = b[1];
      continue;
    }
    const marker = `${nonce}| `;
    const at = line.indexOf(marker);
    if (at >= 0 && /^\s*$/.test(line.slice(0, at))) {
      if (comment && comment !== "skip") comment.lines.push(line.slice(at + marker.length));
      continue; // viewer text: appended verbatim or ignored, never parsed
    }
    // A tool row may carry the marker after its own prefix ("[location] <nonce>| …"): only the part
    // before the marker can be structure.
    const struct = at >= 0 ? line.slice(0, at) : line;
    if (struct.startsWith(`=== END ARTIFACT COMMENTS ${nonce}`)) {
      nonce = null;
      thread = null;
      comment = null;
      continue;
    }
    const th = THREAD_RE.exec(struct);
    if (th) {
      thread = { id: th[1], page: null, comments: [], elided: 0 };
      out.threads.push(thread);
      comment = null;
      continue;
    }
    const more = MORE_THREADS_RE.exec(struct);
    if (more) {
      out.elidedThreads += Number(more[1]);
      continue;
    }
    if (!thread) continue;
    const pg = PAGE_RE.exec(struct);
    if (pg) {
      thread.page = pg[1];
      continue;
    }
    if (CLAUDE_RE.test(struct)) {
      comment = "skip";
      continue;
    }
    const a = ATTR_RE.exec(struct);
    if (a) {
      comment = { author: a[1], access: a[2], sentToClaude: !!a[3], stamp: a[4], lines: [] };
      thread.comments.push(comment);
      continue;
    }
    const el = ELIDED_RE.exec(struct);
    if (el) {
      thread.elided += Number(el[1]);
      comment = null;
      continue;
    }
    // Any other unmarked row ([location], [anchored at], status) closes the open comment.
    if (struct.trim()) comment = null;
  }
  for (const t of out.threads)
    t.comments = t.comments.map(({ lines: ls, ...c }) => ({ ...c, text: ls.join("\n") }));
  return out;
}

/** Give each parsed comment the structured id it maps to (see header), or null. Mutates + returns. */
export function attachIds(parsed, structured) {
  const byThread = new Map(structured.map((t) => [t.id, t]));
  for (const t of parsed.threads) {
    const st = byThread.get(t.id);
    const pool = (st?.comments ?? []).filter((c) => c && c.role !== "assistant" && c.id);
    const used = new Set();
    for (const c of t.comments) {
      const hit = pool.find(
        (s) =>
          !used.has(s.id) && typeof s.created_at === "string" && s.created_at.startsWith(c.stamp),
      );
      if (hit) used.add(hit.id);
      c.commentId = hit?.id ?? null;
    }
  }
  return parsed;
}

/** Parse every rendered block in a tool response and attach structured ids. */
export function parseResponse(r) {
  const merged = { threads: [], elidedThreads: 0, textElidedThreads: 0 };
  for (const s of responseStrings(r)) {
    const p = parseCommentsText(s);
    merged.threads.push(...p.threads);
    merged.elidedThreads += p.elidedThreads;
    merged.textElidedThreads += p.textElidedThreads;
  }
  return attachIds(merged, structuredThreads(r));
}
