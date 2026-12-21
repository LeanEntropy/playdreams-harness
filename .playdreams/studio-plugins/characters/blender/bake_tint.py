"""Offline v1 worker. Only the validated embedded JPEG and fixed-length tint data enter Blender."""
from pathlib import Path
import sys
import bpy
import numpy as np
import json

root = Path(sys.argv[sys.argv.index("--") + 1])
size = 2048
params = (root / "tint.bin").read_bytes()
if len(params) != 3 + size * size // 8:
    raise ValueError("Invalid tint data")
image = bpy.data.images.load(str(root / "atlas.jpg"), check_existing=False)
if tuple(image.size) != (size, size):
    raise ValueError("Invalid atlas")
# Read encoded channel values without scene-linear conversion. Blender starts at the bottom.
image.colorspace_settings.name = "Non-Color"
raw = np.empty(size * size * 4, dtype=np.float32)
image.pixels.foreach_get(raw)
rgba = np.rint(raw.reshape(size, size, 4)[::-1] * 255).astype(np.uint8)
mask = np.unpackbits(np.frombuffer(params, np.uint8, offset=3), bitorder="little")
selected = mask.reshape(size, size).astype(bool)
factors = np.frombuffer(params, np.uint8, count=3).astype(np.uint16)
with (root / "result.bin").open("xb") as output:
    output.write(rgba.tobytes())
    rgba[selected, :3] = (rgba[selected, :3] * factors + 127) // 255
    output.write(rgba.tobytes())
print("PD_RESULT " + json.dumps({"ok": True, "out": "result.bin"}))
