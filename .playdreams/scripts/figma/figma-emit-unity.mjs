/**
 * Planned Figma tree -> the C# editor script that builds the screen as a UGUI prefab. Pure. A script
 * rather than prefab YAML, because only the editor can assign valid file ids; the shared calls live
 * in unity/FigmaUi.cs. All strings go through sanitizeCsharpString.
 */

import { anchorsFor, round } from "./figma-geometry.mjs";
import { sanitizeClassName, sanitizeCsharpString, sanitizeNodeName } from "./figma-sanitize.mjs";

export const UNITY_CAPS = { nativeBox: false, boxShadow: false, textDecoration: true };

const PIVOT = { MIN: 0, CENTER: 0.5, MAX: 1, STRETCH: 0.5, SCALE: 0.5 };
const TEXT_PIVOT = { LEFT: 0, CENTER: 0.5, RIGHT: 1, JUSTIFIED: 0 };
const ROWS = { MIN: "Upper", CENTER: "Middle", MAX: "Lower" };
const COLUMNS = { MIN: "Left", CENTER: "Center", MAX: "Right" };
const TMP_ROWS = { TOP: "Top", CENTER: "", BOTTOM: "Bottom" };
const TMP_COLUMNS = { LEFT: "Left", CENTER: "", RIGHT: "Right", JUSTIFIED: "Justified" };
const SCREEN_TYPES = new Set(["FRAME", "SECTION", "GROUP"]);

const str = (s) => `"${sanitizeCsharpString(String(s ?? ""))}"`;
const num = (n) => `${round(n, 5)}f`;
const vec = (...v) => `new Vector${v.length}(${v.map(num).join(", ")})`;

// TMP names its options TopLeft, Top, TopRight, Left, Center, Right, …
function alignment(row, column) {
  if (row === "CENTER" && column === "CENTER") return "Center";
  if (row === "CENTER" && column === "JUSTIFIED") return "Justified";
  return TMP_ROWS[row] + TMP_COLUMNS[column];
}

function place(node, parent) {
  if (!parent.rect) {
    if (SCREEN_TYPES.has(node.type))
      return [vec(0, 0), vec(1, 1), vec(0, 0), vec(0, 0), vec(0.5, 0.5)];
    return [vec(0, 1), vec(0, 1), vec(0, -node.rect.h), vec(node.rect.w, 0), vec(0, 1)];
  }
  const turned = Boolean(node.rotation || node.flip);
  const { h, v } = anchorsFor(node.rect, node.constraints, parent.rect, turned);
  const edges = [
    vec(h.near, 1 - v.far),
    vec(h.far, 1 - v.near),
    vec(h.from, -v.to),
    vec(h.to, -v.from),
  ];
  // Rotation turns around the pivot (Figma: top-left); otherwise the pivot is where growth starts.
  const hugging = node.text?.resize === "WIDTH_AND_HEIGHT";
  if (node.draw.fit === "FIT" && !turned) return [...edges, vec(0.5, 0.5)]; // it centres on the pivot
  const px = hugging ? TEXT_PIVOT[node.text.alignH] : PIVOT[node.constraints.h];
  const py = 1 - PIVOT[node.constraints.v];
  return [...edges, turned ? vec(0, 1) : vec(px, py)];
}

function itemCall(id, node) {
  const { rect, sizing } = node;
  // FILL shares the free space; FIXED keeps its size; HUG may grow past the designed size.
  const axis = (mode, size) =>
    mode === "FILL" ? [0, 0, 1] : [size, mode === "FIXED" ? size : -1, 0];
  const w = axis(sizing.h, rect.w);
  const h = axis(sizing.v, rect.h);
  const args = [w[0], h[0], w[1], h[1], w[2], h[2]].map(num).join(", ");
  return `FigmaUi.Item(${id}, ${args});`;
}

function textCalls(id, node, folder) {
  const { text, draw } = node;
  const row = text.resize === "NONE" || text.resize === "TRUNCATE" ? text.alignV : "CENTER";
  const args = [
    id,
    str(text.value),
    num(text.size),
    str(draw.color),
    `TextAlignmentOptions.${alignment(row, text.alignH)}`,
    str(text.family),
    str(text.style),
    text.resize !== "WIDTH_AND_HEIGHT",
  ];
  const t = `${id}t`;
  const out = [`var ${t} = FigmaUi.Text(${args.join(", ")});`];
  const em = (px) => num((px / text.size) * 100); // TMP spacing is in hundredths of an em
  if (text.letterSpacing) out.push(`${t}.characterSpacing = ${em(text.letterSpacing)};`);
  if (text.extraLeading) out.push(`${t}.lineSpacing = ${em(text.extraLeading)};`);
  if (text.ellipsis) out.push(`${t}.overflowMode = TextOverflowModes.Ellipsis;`);
  if (text.decoration === "UNDERLINE") out.push(`${t}.fontStyle = FontStyles.Underline;`);
  if (text.decoration === "STRIKETHROUGH") out.push(`${t}.fontStyle = FontStyles.Strikethrough;`);
  const { outline, shadow } = draw;
  if (outline || shadow) {
    const line = [num(outline?.width), str(outline?.color)];
    const drop = [num(shadow?.x), num(shadow?.y), str(shadow?.color)];
    out.push(`FigmaUi.TextLook(${[t, str(folder), ...line, ...drop].join(", ")});`);
  }
  return out;
}

/**
 * @param {{ nodes: Array<object>, assets: Map<string, object> }} plan planTree(tree, UNITY_CAPS)
 *   with its assets collected (9-slice borders come from there).
 * @param {{ slug: string, assetDir: string, files?: Map<string, string> }} opts
 *   assetDir: Unity folder of the prefab; files: asset key -> Unity path.
 */
export function emitUnityBuilder(plan, { slug, assetDir, files = new Map() }) {
  const cls = `FigmaBuild_${sanitizeClassName(slug)}`;
  const folder = `${assetDir}/${slug}`;
  const prefab = `${assetDir}/${slug}.prefab`;
  const root = plan.nodes[0];
  const body = [];
  const known = new Map([[null, { id: "canvas" }]]);

  plan.nodes.forEach((node, i) => {
    const { draw } = node;
    const id = `n${i}`;
    const parent = known.get(node.parentId);
    known.set(node.id, { id, rect: node.rect, layout: node.layout });
    const call = (name, ...args) => body.push(`FigmaUi.${name}(${[id, ...args].join(", ")});`);
    const name = str(sanitizeNodeName(node.name));
    body.push(
      "",
      `var ${id} = FigmaUi.Node(${parent.id}, ${name}, ${place(node, parent).join(", ")});`,
    );
    if (node.rotation || node.flip) call("Turn", num(node.rotation), Boolean(node.flip));
    if (node.opacity !== undefined) call("Alpha", num(node.opacity));
    if (parent.layout) {
      if (node.sizing) body.push(itemCall(id, node));
      else call("Float");
    }

    if (draw.as === "text") body.push(...textCalls(id, node, folder));
    else if (draw.as === "box") call("Box", str(draw.fill));
    else if (draw.as === "slice") {
      const { border, scale } = plan.assets.get(draw.asset);
      const edges = vec(border.l, border.b, border.r, border.t);
      let target = id;
      if (draw.grow.some(Boolean)) {
        // An outside stroke reaches past the layer, so its picture sits on a slightly larger child.
        const [l, t, r, b] = draw.grow;
        target = `${id}s`;
        const spot = [vec(0, 0), vec(1, 1), vec(-l, -b), vec(r, t), vec(0.5, 0.5)].join(", ");
        body.push(`var ${target} = FigmaUi.Node(${id}, "Outline", ${spot});`);
        if (node.layout) body.push(`FigmaUi.Float(${target});`);
      }
      body.push(`FigmaUi.Slice(${target}, ${str(files.get(draw.asset))}, ${scale}, ${edges});`);
    } else if (draw.as === "image" && files.has(draw.asset)) {
      const size = [num(node.rect.w), num(node.rect.h)];
      call("Picture", str(files.get(draw.asset)), str(draw.fit), num(draw.opacity), ...size);
    }

    if (node.clip) {
      const own = draw.as !== "none" && !(draw.as === "slice" && draw.grow.some(Boolean));
      call("Clip", Boolean(node.radii && own));
      if (node.radii && !own) {
        const what = "rounded clipping: clips to the square box";
        plan.notes.push({ id: node.id, name: node.name, how: "approximated", what });
      }
    }
    if (node.layout) {
      const { dir, gap, pad, main, cross, hug } = node.layout;
      const [column, row] = dir === "H" ? [main, cross] : [cross, main];
      const pads = [pad.l, pad.r, pad.t, pad.b].map((v) => Math.round(v));
      const anchor = `TextAnchor.${ROWS[row] ?? "Upper"}${COLUMNS[column] ?? "Left"}`;
      call("Flow", dir === "H", num(gap), ...pads, anchor);
      if (!(parent.layout && node.sizing) && i > 0 && (hug.h || hug.v)) call("Hug", hug.h, hug.v);
    }
    if (node.visible === false) body.push(`${id}.gameObject.SetActive(false);`);
  });

  return `// GENERATED by figma-export-unity.mjs. Do not edit; change the design and export again.
using TMPro;
using UnityEditor;
using UnityEngine;

public static class ${cls}
{
    const string Prefab = ${str(prefab)};

    [MenuItem("PlayDreams/Figma/Build ${slug}")]
    public static void Build() => Run(false);

    [MenuItem("PlayDreams/Figma/Rebuild ${slug} (backs up your edits)")]
    public static void Rebuild() => Run(true);

    static void Run(bool overwrite)
    {
        if (!FigmaUi.Editable(Prefab, overwrite)) return;
        var canvas = FigmaUi.Canvas(${str(sanitizeClassName(slug))}, ${num(root.rect.w)}, ${num(root.rect.h)});
        try
        {
            Fill(canvas);
            FigmaUi.Save(canvas, Prefab);
        }
        finally
        {
            Object.DestroyImmediate(canvas.gameObject);
        }
    }

    static void Fill(RectTransform canvas)
    {${body.map((l) => (l ? `\n        ${l}` : "\n")).join("")}
    }
}
`;
}
