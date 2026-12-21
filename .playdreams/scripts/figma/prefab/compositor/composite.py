#!/usr/bin/env python3
"""
Deterministic Unity-UI -> flat-PNG compositor for the prefab-to-figma tool.

Reads <dir>/spec.json, composites each component's `image` and `rect` layers
(bottom->top) onto a transparent RGBA canvas of the component's size, and writes
<dir>/render/<name>.png (one flat BACKGROUND per component). TEXT layers are
SKIPPED — they are re-created as LIVE, editable text layers in Figma (nothing
about the text is baked). Source sprites are read from <dir>/sprites/.

Pure local image work (Pillow). No network, no Figma, no randomness: integer LUT
tint, LANCZOS resample, cumulative-integer 9-slice band tiling -> same input,
same bytes out.

Usage: python composite.py --dir <workdir>   (workdir has spec.json + sprites/)
"""

import argparse
import json
import os
import sys

from PIL import Image


def hex_to_rgb(h):
    h = str(h).strip().lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    if len(h) < 6:
        h = h.ljust(6, "0")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


def is_white(h):
    return hex_to_rgb(h) == (255, 255, 255)


def apply_tint(sprite, tint_hex):
    tr, tg, tb = hex_to_rgb(tint_hex)
    r, g, b, a = sprite.split()
    r = r.point(lambda v, m=tr: (v * m) // 255)
    g = g.point(lambda v, m=tg: (v * m) // 255)
    b = b.point(lambda v, m=tb: (v * m) // 255)
    return Image.merge("RGBA", (r, g, b, a))


def apply_opacity(sprite, opacity):
    if opacity is None or opacity >= 0.999:
        return sprite
    r, g, b, a = sprite.split()
    o = max(0.0, min(1.0, float(opacity)))
    a = a.point(lambda v, m=o: int(round(v * m)))
    return Image.merge("RGBA", (r, g, b, a))


def _fit_insets(near, far, size):
    total = near + far
    if total > size and total > 0:
        s = size / total
        return near * s, far * s
    return near, far


def _sample_span(a, b, size):
    ia = max(0, min(int(round(a)), size))
    ib = max(0, min(int(round(b)), size))
    if ib <= ia:
        p = min(max(ia, 0), size - 1)
        return p, p + 1
    return ia, ib


def nine_slice(sprite, tw, th, l, r, t, b):
    """9-slice `sprite` to (tw,th) with SOURCE-px insets l/r/t/b (top-left origin)."""
    sw, sh = sprite.size
    tw = max(1, int(round(tw)))
    th = max(1, int(round(th)))
    l, r = _fit_insets(l, r, sw)
    t, b = _fit_insets(t, b, sh)
    tl, tr = _fit_insets(l, r, tw)
    tt, tb = _fit_insets(t, b, th)

    col_src = [(0.0, l), (l, sw - r), (sw - r, float(sw))]
    row_src = [(0.0, t), (t, sh - b), (sh - b, float(sh))]
    tlc, trc, ttc, tbc = int(round(tl)), int(round(tr)), int(round(tt)), int(round(tb))
    col_tgt = [(0, tlc), (tlc, tw - trc), (tw - trc, tw)]
    row_tgt = [(0, ttc), (ttc, th - tbc), (th - tbc, th)]

    out = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
    for i in range(3):
        ty0, ty1 = row_tgt[i]
        cell_h = ty1 - ty0
        if cell_h <= 0:
            continue
        ssy0, ssy1 = _sample_span(row_src[i][0], row_src[i][1], sh)
        for j in range(3):
            tx0, tx1 = col_tgt[j]
            cell_w = tx1 - tx0
            if cell_w <= 0:
                continue
            ssx0, ssx1 = _sample_span(col_src[j][0], col_src[j][1], sw)
            cell = sprite.crop((ssx0, ssy0, ssx1, ssy1))
            if cell.size != (cell_w, cell_h):
                cell = cell.resize((cell_w, cell_h), Image.LANCZOS)
            out.paste(cell, (tx0, ty0))
    return out


def composite_image(canvas, layer, assets, log):
    W, H = canvas.size
    asset = layer.get("asset")
    path = os.path.join(assets, asset) if asset else None
    if not asset or not path or not os.path.exists(path):
        log.append("    [skip] missing asset: %s" % asset)
        return canvas
    x, y, w, h = layer.get("rect", [0, 0, 0, 0])
    iw, ih = int(round(w)), int(round(h))
    if iw <= 0 or ih <= 0:
        log.append("    [skip] zero-size image rect %s (%s)" % (layer.get("rect"), asset))
        return canvas
    sprite = Image.open(path).convert("RGBA")
    tint = layer.get("tint")
    if tint and not is_white(tint):
        sprite = apply_tint(sprite, tint)
    if layer.get("imageType") == "sliced":
        ns = layer.get("nineSlice", {}) or {}
        rendered = nine_slice(sprite, iw, ih, float(ns.get("l", 0)), float(ns.get("r", 0)), float(ns.get("t", 0)), float(ns.get("b", 0)))
    else:
        rendered = sprite.resize((iw, ih), Image.LANCZOS)
    rendered = apply_opacity(rendered, layer.get("opacity"))
    tmp = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    tmp.paste(rendered, (int(round(x)), int(round(y))), rendered)
    return Image.alpha_composite(canvas, tmp)


def composite_rect(canvas, layer, log):
    W, H = canvas.size
    x, y, w, h = layer.get("rect", [0, 0, 0, 0])
    ix, iy, iw, ih = int(round(x)), int(round(y)), int(round(w)), int(round(h))
    if iw <= 0 or ih <= 0:
        log.append("    [skip] zero-size rect %s" % layer.get("rect"))
        return canvas
    r, g, b = hex_to_rgb(layer.get("fill", "#000000"))
    a = int(round(255 * max(0.0, min(1.0, float(layer.get("opacity", 1))))))
    block = Image.new("RGBA", (iw, ih), (r, g, b, a))
    tmp = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    tmp.paste(block, (ix, iy), block)
    return Image.alpha_composite(canvas, tmp)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True, help="workdir containing spec.json + assets/, receives render/")
    args = ap.parse_args()
    base = os.path.abspath(args.dir)
    with open(os.path.join(base, "spec.json"), encoding="utf-8") as f:
        spec = json.load(f)
    sprites = os.path.join(base, "sprites")   # source sprite inputs
    render = os.path.join(base, "render")     # composited background outputs
    os.makedirs(render, exist_ok=True)

    ok, skipped, failed = [], [], []
    for comp in spec["components"]:
        name = comp["name"]
        flat = [L for L in comp.get("layers", []) if L.get("type") in ("image", "rect")]
        if not flat:
            skipped.append(name)
            continue
        w, h = comp["size"]
        W, H = int(round(w)), int(round(h))
        if W < 1 or H < 1:
            skipped.append(name)
            print("SKIP (degenerate size %s): %s" % (comp["size"], name))
            continue
        log = []
        try:
            canvas = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            for L in comp.get("layers", []):
                if L.get("type") == "image":
                    canvas = composite_image(canvas, L, sprites, log)
                elif L.get("type") == "rect":
                    canvas = composite_rect(canvas, L, log)
            out_path = os.path.join(render, name + ".png")
            canvas.save(out_path)
            with Image.open(out_path) as chk:
                assert chk.size == (W, H), "size %s != %s" % (chk.size, (W, H))
            ok.append(name)
            print("OK  %-48s %dx%d" % (name, W, H))
            for line in log:
                print(line)
        except Exception as e:  # noqa: BLE001
            failed.append((name, repr(e)))
            print("FAIL %s -> %r" % (name, e))

    print("\n===== COMPOSITE SUMMARY =====")
    print("rendered OK : %d" % len(ok))
    print("skipped     : %d" % len(skipped))
    print("failed      : %d" % len(failed))
    for n, why in failed:
        print("   FAIL %s : %s" % (n, why))
    total = sum(os.path.getsize(os.path.join(render, f)) for f in os.listdir(render) if f.endswith(".png"))
    print("render/ background PNGs: %d, %.2f MB" % (len([f for f in os.listdir(render) if f.endswith(".png")]), total / 1048576.0))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
