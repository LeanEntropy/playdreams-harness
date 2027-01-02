// Markdown-ish chat text: paragraphs, bullet and numbered lists (one nested level), fenced code
// with a copy button, and inline `code`, **bold**, *italic*, http(s) links. The parse is pure data (blocks of strings); `renderText` builds DOM nodes and sets every
// string with textContent, so artist and agent text is never interpreted as HTML. Loaded by the
// browser and by node:test alike (renderText needs a document; parseBlocks/parseInline do not).

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBER = /^\s*\d{1,3}[.)]\s+(.*)$/;
const FENCE = /^\s*```/;

/** text → [{ type: "p", lines } | { type: "ul" | "ol", items: [{ text, sub }] } | { type: "code", text }] */
export function parseBlocks(text) {
  const blocks = [];
  let cur = null;
  const close = () => {
    cur = null;
  };
  const lines = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE.test(line)) {
      const body = [];
      for (i++; i < lines.length && !FENCE.test(lines[i]); i++) body.push(lines[i]);
      blocks.push({ type: "code", text: body.join("\n") });
      close();
      continue;
    }
    if (!line.trim()) {
      close();
      continue;
    }
    const b = BULLET.exec(line);
    const n = b ? null : NUMBER.exec(line);
    const inList = cur?.type === "ul" || cur?.type === "ol";
    const indented = /^\s{2,}/.test(line);
    if ((b || n) && inList && indented) {
      // One level of nesting: an indented bullet under the last item.
      cur.items[cur.items.length - 1].sub.push((b ?? n)[1]);
      continue;
    }
    if (b || n) {
      const type = b ? "ul" : "ol";
      if (cur?.type !== type) {
        cur = { type, items: [] };
        blocks.push(cur);
      }
      cur.items.push({ text: (b ?? n)[1], sub: [] });
      continue;
    }
    if (inList) {
      // A continuation line of the last item (indented) or a new paragraph.
      if (indented) {
        const item = cur.items[cur.items.length - 1];
        if (item.sub.length) item.sub[item.sub.length - 1] += ` ${line.trim()}`;
        else item.text += ` ${line.trim()}`;
        continue;
      }
      close();
    }
    if (cur?.type !== "p") {
      cur = { type: "p", lines: [] };
      blocks.push(cur);
    }
    cur.lines.push(line);
  }
  return blocks;
}

/** Only http(s) URLs become links; anything else (javascript:, data:, relative) stays text. */
export function safeHref(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * One line → [{ t: "text" | "code" | "strong" | "em", v } | { t: "link", v, href }]. Unclosed
 * markers stay literal text; a link whose URL is not http(s) stays literal text too.
 */
export function parseInline(s) {
  const out = [];
  const re =
    /`([^`]+)`|\*\*([^*]+)\*\*|(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])|(?<!\w)_([^_\s][^_]*?)_(?!\w)|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
  let last = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index > last) out.push({ t: "text", v: s.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ t: "code", v: m[1] });
    else if (m[2] !== undefined) out.push({ t: "strong", v: m[2] });
    else if (m[3] !== undefined || m[4] !== undefined) out.push({ t: "em", v: m[3] ?? m[4] });
    else {
      const href = safeHref(m[6] ?? m[7]);
      out.push(href ? { t: "link", v: m[5] ?? m[7], href } : { t: "text", v: m[0] });
    }
    last = re.lastIndex;
  }
  if (last < s.length) out.push({ t: "text", v: s.slice(last) });
  return out;
}

function inline(doc, parent, s) {
  for (const part of parseInline(s)) {
    if (part.t === "text") {
      parent.append(doc.createTextNode(part.v));
      continue;
    }
    const n = doc.createElement(part.t === "link" ? "a" : part.t);
    n.textContent = part.v;
    if (part.t === "link") {
      n.setAttribute("href", part.href);
      n.setAttribute("target", "_blank");
      n.setAttribute("rel", "noopener noreferrer");
    }
    parent.append(n);
  }
}

function copyButton(doc, text) {
  const b = doc.createElement("button");
  b.setAttribute("type", "button");
  b.className = "sc-copy";
  b.textContent = "Copy";
  b.addEventListener?.("click", () =>
    globalThis.navigator?.clipboard?.writeText(text).then(
      () => {
        b.textContent = "Copied";
        setTimeout(() => {
          b.textContent = "Copy";
        }, 1500);
      },
      () => {
        b.textContent = "Copy failed";
      },
    ),
  );
  return b;
}

/** Render `text` into a DocumentFragment of <p>/<ul>/<ol>/<pre> — textContent only. */
export function renderText(text, doc = globalThis.document) {
  const frag = doc.createDocumentFragment();
  for (const b of parseBlocks(text)) {
    if (b.type === "code") {
      const box = doc.createElement("div");
      box.className = "sc-code";
      const pre = doc.createElement("pre");
      const code = doc.createElement("code");
      code.textContent = b.text;
      pre.append(code);
      box.append(copyButton(doc, b.text), pre);
      frag.append(box);
    } else if (b.type === "p") {
      const p = doc.createElement("p");
      b.lines.forEach((l, i) => {
        if (i) p.append(doc.createElement("br"));
        inline(doc, p, l);
      });
      frag.append(p);
    } else {
      const list = doc.createElement(b.type);
      for (const item of b.items) {
        const li = doc.createElement("li");
        inline(doc, li, item.text);
        if (item.sub.length) {
          const sub = doc.createElement("ul");
          for (const s of item.sub) {
            const sli = doc.createElement("li");
            inline(doc, sli, s);
            sub.append(sli);
          }
          li.append(sub);
        }
        list.append(li);
      }
      frag.append(list);
    }
  }
  return frag;
}
