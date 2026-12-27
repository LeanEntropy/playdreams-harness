// Tolerant zero-dep XML reader + Android-manifest node helpers, extracted from verify-manifest.mjs
// to keep that gate under the 300-line cap. PURE; unit-tested through verify-manifest.test.mjs.
// Minimal, tolerant XML parser → { tag, attrs:{}, children:[] } tree. bundletool's manifest dump is
// well-formed XML; we avoid a dependency and a fragile nested-regex by walking tags with a stack.
// Skips <?xml?>, <!-- --> and <!DOCTYPE>; handles self-closing tags and single/double-quoted attrs.
export function parseManifestXml(xml) {
  const s = String(xml || "");
  const root = { tag: "#root", attrs: {}, children: [] };
  const stack = [root];
  const attrRe = /([:\w.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt === -1) break;
    i = lt;
    if (s.startsWith("<!--", i)) {
      const e = s.indexOf("-->", i);
      i = e === -1 ? s.length : e + 3;
      continue;
    }
    if (s.startsWith("<?", i)) {
      const e = s.indexOf("?>", i);
      i = e === -1 ? s.length : e + 2;
      continue;
    }
    if (s.startsWith("<!", i)) {
      const e = s.indexOf(">", i);
      i = e === -1 ? s.length : e + 1;
      continue;
    }
    const gt = s.indexOf(">", i);
    if (gt === -1) break;
    let inner = s.slice(i + 1, gt).trim();
    i = gt + 1;
    if (inner.startsWith("/")) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const selfClose = inner.endsWith("/");
    if (selfClose) inner = inner.slice(0, -1).trim();
    const sp = inner.search(/\s/);
    const tag = sp === -1 ? inner : inner.slice(0, sp);
    const attrStr = sp === -1 ? "" : inner.slice(sp);
    const attrs = {};
    for (const m of attrStr.matchAll(attrRe)) attrs[m[1]] = m[3] !== undefined ? m[3] : m[4];
    const node = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClose) stack.push(node);
  }
  return root;
}

// All descendant nodes with a given tag (recursive).
export function findAll(node, tag, out = []) {
  for (const c of node.children || []) {
    if (c.tag === tag) out.push(c);
    findAll(c, tag, out);
  }
  return out;
}
export const kids = (node, tag) => (node.children || []).filter((c) => c.tag === tag);

// Does this <activity>/<activity-alias> carry a launcher intent-filter (BOTH MAIN action AND LAUNCHER
// category in the SAME filter)?
export function isLauncher(node) {
  for (const f of kids(node, "intent-filter")) {
    const actions = kids(f, "action").map((a) => a.attrs["android:name"]);
    const cats = kids(f, "category").map((c) => c.attrs["android:name"]);
    if (
      actions.includes("android.intent.action.MAIN") &&
      cats.includes("android.intent.category.LAUNCHER")
    )
      return true;
  }
  return false;
}

/**
 * The given on/off attributes that are not plainly off, as `name="value"`. Anything but a written-out
 * false counts: a reference (@bool/x, @0x7f...) can mean true, and differ from phone to phone.
 */
export const notOff = (attrs, names) =>
  names
    .filter((n) => attrs[n] !== undefined && !/^(false|0|0x0+)$/i.test(attrs[n]))
    .map((n) => `${n}="${attrs[n]}"`);

// exported: true if android:exported="true"; false if ="false"; when the attr is ABSENT it is
// implied-true only if the node has an intent-filter (the pre-API-31 default). enabled defaults true.
export function exportedState(node) {
  const exp = node.attrs["android:exported"];
  const en = node.attrs["android:enabled"];
  const hasFilter = kids(node, "intent-filter").length > 0;
  const exported = exp === "true" ? true : exp === "false" ? false : hasFilter;
  const enabled = en !== "false";
  return { exported, enabled };
}

export const manifestNode = (xml) => {
  const root = parseManifestXml(xml);
  return root.children.find((c) => c.tag === "manifest") || { attrs: {}, children: [] };
};
