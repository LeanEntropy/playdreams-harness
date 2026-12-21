// `art-gen.mjs perceive-decode --map i-NNN`: decode (or finish decoding) a stored perception map
// for free. Nothing is reserved or spent: the map is already paid for and stored. A complete
// manifest for the current decoder is adopted as is; otherwise the outputs are republished from the
// map and the pinned source blob, and --out (from the map's own plan) is written in the cwd's
// checkout when there is one.
import { publishPerception } from "./art-gen-perceive-deliver.mjs";
import { resolveWriteTarget } from "./art-write-root.mjs";

const refused = (code, error) => ({ code: 1, out: { status: "refused", code, error } });

/** argv after the subcommand -> { code, out }. o = { root, cwd, localDeps }. */
export async function perceiveDecode(argv, { root, cwd, localDeps }) {
  const [flag, map, ...extra] = argv;
  if (flag !== "--map" || !/^i-[0-9]{3,6}$/.test(map ?? "") || extra.length)
    return refused("BAD_ARGS", "usage: art-gen.mjs perceive-decode --map i-NNN");
  try {
    const { studio } = await localDeps(root);
    let target = null;
    try {
      target = resolveWriteTarget(root, { cwd });
    } catch {
      target = null; // no checkout: decode into the store only
    }
    const r = publishPerception(studio, map, { target });
    return {
      code: 0,
      out: { ok: true, map, ...r, manifest: undefined, outputs: r.manifest.outputs },
    };
  } catch (e) {
    return refused(typeof e?.code === "string" ? e.code : "FAILED", String(e?.message ?? e));
  }
}
