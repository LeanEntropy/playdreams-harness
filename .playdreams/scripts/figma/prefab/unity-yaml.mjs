/**
 * unity-yaml — a small, PURE (no I/O, no LLM) parser for the narrow slice of
 * Unity's YAML dialect that .prefab / .asset files use. Unity serialises with a
 * regular 2-space-indented subset (block maps, block sequences, and flat inline
 * "flow" maps for vectors/refs like {x: 0, y: 4} / {fileID: 123, guid: ab, type: 3}).
 * A full YAML engine is overkill and fragile here; this handles exactly what the
 * Layer Lab prefabs contain, deterministically.
 *
 * Output shape: parsePrefab(text) -> { byId: Map<fileID(string), node> } where
 *   node = { classId, fileID, typeName, props }
 * and props is the nested plain-object body under the document's single root key
 * (e.g. "RectTransform"). ALL scalar leaves are kept as STRINGS (fileIDs are
 * 64-bit and must not lose precision through Number()); consumers coerce with
 * Number() only where they use a value. Same text in -> byte-identical structure
 * out, so it is golden-file testable (unity-yaml.test.mjs).
 */

function indentOf(line) {
  let n = 0;
  while (n < line.length && line[n] === " ") n++;
  return n;
}

/** Parse a flat inline flow map/seq: "{a: 1, b: 2}" -> {a:"1",b:"2"}; "[]" -> [];
 *  "{}" -> {}. Values are simple scalars (these files never nest inside flow). */
export function parseInline(s) {
  const t = s.trim();
  if (t === "[]") return [];
  if (t === "{}") return {};
  if (t.startsWith("{") && t.endsWith("}")) {
    const inner = t.slice(1, -1).trim();
    if (inner === "") return {};
    const obj = {};
    for (const part of inner.split(",")) {
      const idx = part.indexOf(":");
      if (idx < 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      obj[k] = v;
    }
    return obj;
  }
  // bare scalar
  return t;
}

/** Strip surrounding YAML quotes from a scalar and unescape. Single-quoted: an
 *  interior '' is a literal '. Double-quoted: \" -> " and \\ -> \. Unquoted (or
 *  unbalanced/too-short) values pass through unchanged. Unity quotes a scalar
 *  precisely when the value needs it — e.g. it contains a ':' (m_text: 'Music :'). */
export function unquoteScalar(s) {
  const t = String(s);
  if (t.length >= 2) {
    const q = t[0];
    if (q === "'" && t[t.length - 1] === "'") return t.slice(1, -1).replace(/''/g, "'");
    if (q === '"' && t[t.length - 1] === '"') return t.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  return t;
}

function parseScalar(rest) {
  const t = rest.trim();
  if (t.startsWith("{") || t.startsWith("[")) return parseInline(t);
  return unquoteScalar(t); // raw string; consumer coerces
}

// A cursor over the (indent-preserving) lines of one document body.
function makeCursor(lines) {
  return { lines, i: 0 };
}

function peekIndent(cur) {
  let j = cur.i;
  while (j < cur.lines.length && cur.lines[j].trim() === "") j++;
  if (j >= cur.lines.length) return null;
  return indentOf(cur.lines[j]);
}

function skipBlank(cur) {
  while (cur.i < cur.lines.length && cur.lines[cur.i].trim() === "") cur.i++;
}

function parseMap(cur, indent) {
  const obj = {};
  while (true) {
    skipBlank(cur);
    if (cur.i >= cur.lines.length) break;
    const line = cur.lines[cur.i];
    const ind = indentOf(line);
    if (ind < indent) break;
    if (ind > indent) break; // defensive: not a sibling key
    const content = line.slice(indent);
    if (content.startsWith("- ")) break; // a sequence belongs to the parent key
    const ci = content.indexOf(":");
    if (ci < 0) {
      cur.i++;
      continue;
    } // tolerate stray lines
    const key = content.slice(0, ci).trim();
    const rest = content.slice(ci + 1).trim();
    cur.i++;
    if (rest === "") {
      const ni = peekIndent(cur);
      const nextLine = cur.lines[skipToNext(cur)];
      if (ni !== null && ni > indent) {
        // deeper block: nested map or sequence
        if (nextLine.slice(ni).startsWith("- ")) obj[key] = parseSeq(cur, ni);
        else obj[key] = parseMap(cur, ni);
      } else if (
        ni === indent &&
        nextLine !== undefined &&
        nextLine.slice(indent).startsWith("- ")
      ) {
        // Unity style: block-sequence items sit at the SAME indent as their key.
        obj[key] = parseSeq(cur, indent);
      } else {
        obj[key] = "";
      }
    } else {
      obj[key] = parseScalar(rest);
    }
  }
  return obj;
}

function skipToNext(cur) {
  let j = cur.i;
  while (j < cur.lines.length && cur.lines[j].trim() === "") j++;
  return j;
}

function parseSeq(cur, indent) {
  const arr = [];
  while (true) {
    skipBlank(cur);
    if (cur.i >= cur.lines.length) break;
    const line = cur.lines[cur.i];
    const ind = indentOf(line);
    if (ind < indent) break;
    const content = line.slice(indent);
    if (!content.startsWith("- ")) break;
    const rest = content.slice(2);
    cur.i++;
    if (rest.startsWith("{") || rest.startsWith("[")) {
      arr.push(parseInline(rest));
    } else if (rest.includes(":")) {
      // "- key: val" starts a map item; its remaining keys are indented to
      // (indent + 2). Re-parse the first pair plus any continuation lines as a map.
      const subLines = [" ".repeat(indent + 2) + rest];
      while (cur.i < cur.lines.length) {
        const l = cur.lines[cur.i];
        if (l.trim() === "") {
          subLines.push(l);
          cur.i++;
          continue;
        }
        if (indentOf(l) >= indent + 2) {
          subLines.push(l);
          cur.i++;
        } else break;
      }
      const sub = makeCursor(subLines);
      arr.push(parseMap(sub, indent + 2));
    } else {
      arr.push(unquoteScalar(rest.trim()));
    }
  }
  return arr;
}

/** text of a whole .prefab -> { byId: Map<fileID, {classId, fileID, typeName, props}> } */
export function parsePrefab(text) {
  const raw = text.split(/\r?\n/);
  const docs = [];
  let cur = null;
  for (const line of raw) {
    if (line.startsWith("--- ")) {
      const m = line.match(/--- !u!(\d+) &(\d+)/);
      cur = { classId: m ? m[1] : null, fileID: m ? m[2] : null, lines: [] };
      docs.push(cur);
    } else if (line.startsWith("%")) {
    } else if (cur) {
      cur.lines.push(line);
    }
  }
  const byId = new Map();
  for (const d of docs) {
    const c = makeCursor(d.lines);
    const body = parseMap(c, 0);
    const typeName = Object.keys(body)[0];
    byId.set(d.fileID, {
      classId: d.classId,
      fileID: d.fileID,
      typeName,
      props: (typeName && body[typeName]) || {},
    });
  }
  return { byId };
}
