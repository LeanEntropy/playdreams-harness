// Map assembly for the procedural surface bake: evaluate a surface program over a texel
// grid, derive the tangent-space normal from the height field, derive cavity AO, and
// encode the three maps into the byte layouts Godot / three.js / Unity sample directly.
//
// COLOUR SPACE, stated once and enforced here:
//   albedo  sRGB-encoded  (the ONE map that carries the transfer curve)
//   normal  LINEAR        (a vector, not a colour — sRGB would bend it)
//   orm     LINEAR        (R=occlusion, G=roughness, B=metallic)
//
// The sRGB transfer curve is the only transcendental anywhere in the bake, so it is a
// FROZEN CONSTANT TABLE rather than a Math.pow call: pow's last ulp is allowed to differ
// between engine builds, and one ulp can flip an 8-bit quantization boundary and break
// byte-repeatability across machines. SRGB_DECODE below is the exact IEC 61966-2-1 curve
// sampled at the 256 byte values, and surface-maps.test.mjs asserts it still agrees with
// Math.pow — so a drift becomes a red test, not a silent difference.
import { createHash } from "node:crypto";
import { encodePng } from "./png-codec.mjs";
import { PROGRAMS, resolveParams } from "./surface-programs.mjs";

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// sRGB byte -> linear. IEC 61966-2-1, 12 significant digits.
// biome-ignore format: a 256-entry transfer table reads as a table, not as one value per line.
const SRGB_DECODE = [
  0, 0.000303526983549, 0.000607053967098, 0.000910580950647, 0.0012141079342, 0.00151763491774,
  0.00182116190129, 0.00212468888484, 0.00242821586839, 0.00273174285194, 0.00303526983549,
  0.0033465357639, 0.00367650732405, 0.0040247170185, 0.00439144203741, 0.00477695348069,
  0.00518151670234, 0.0056053916242, 0.00604883302286, 0.00651209079259, 0.00699541018727,
  0.00749903204323, 0.00802319298538, 0.00856812561807, 0.00913405870222, 0.00972121732024,
  0.0103298230296, 0.0109600940065, 0.0116122451797, 0.0122864883569, 0.0129830323422,
  0.0137020830473, 0.0144438435961, 0.0152085144229, 0.0159962933655, 0.0168073757529,
  0.0176419544884, 0.0185002201284, 0.0193823609569, 0.0202885630567, 0.021219010376,
  0.0221738847934, 0.0231533661781, 0.0241576324485, 0.0251868596274, 0.0262412218948,
  0.0273208916391, 0.0284260395044, 0.0295568344378, 0.030713443733, 0.031896033073,
  0.0331047665709, 0.0343398068087, 0.035601314875, 0.0368894504011, 0.0382043715953,
  0.0395462352767, 0.0409151969069, 0.0423114106208, 0.043735029257, 0.0451862043857,
  0.0466650863369, 0.0481718242269, 0.0497065659841, 0.051269458374, 0.0528606470232,
  0.0544802764424, 0.0561284900496, 0.0578054301911, 0.059511238163, 0.0612460542316,
  0.0630100176532, 0.0648032666929, 0.0666259386438, 0.0684781698444, 0.0703600956966,
  0.0722718506823, 0.0742135683801, 0.0761853814813, 0.0781874218052, 0.0802198203145,
  0.0822827071298, 0.0843762115441, 0.0865004620365, 0.0886555862858, 0.0908417111834,
  0.0930589628467, 0.095307466631, 0.0975873471419, 0.0998987282471, 0.102241733088,
  0.104616484091, 0.107023102978, 0.109461710778, 0.111932427837, 0.114435373827, 0.116970667759,
  0.119538427988, 0.12213877223, 0.124771817561, 0.127437680436, 0.13013647669, 0.132868321554,
  0.135633329655, 0.138431615032, 0.14126329114, 0.144128470858, 0.147027266498, 0.149959789811,
  0.152926151996, 0.155926463708, 0.158960835061, 0.162029375639, 0.165132194502, 0.16826940019,
  0.171441100733, 0.174647403656, 0.177888415984, 0.18116424425, 0.1844749945, 0.187820772301,
  0.191201682741, 0.194617830442, 0.19806931956, 0.201556253794, 0.20507873639, 0.208636870145,
  0.212230757414, 0.215860500114, 0.219526199729, 0.223227957317, 0.22696587351, 0.230740048524,
  0.234550582161, 0.238397573812, 0.242281122466, 0.246201326708, 0.25015828473, 0.254152094331,
  0.258182852922, 0.26225065753, 0.266355604803, 0.270497791013, 0.27467731206, 0.278894263477,
  0.28314874043, 0.287440837727, 0.291770649818, 0.296138270798, 0.300543794416, 0.30498731407,
  0.309468922818, 0.313988713376, 0.318546778125, 0.323143209113, 0.327778098057, 0.332451536346,
  0.337163615048, 0.341914424909, 0.346704056355, 0.3515325995, 0.356400144146, 0.361306779784,
  0.366252595599, 0.371237680474, 0.376262122991, 0.381326011433, 0.386429433787, 0.39157247775,
  0.396755230726, 0.401977779832, 0.407240211902, 0.412542613484, 0.417885070848, 0.423267669986,
  0.428690496614, 0.434153636175, 0.439657173841, 0.445201194516, 0.450785782838, 0.45641102318,
  0.462076999654, 0.467783796112, 0.473531496148, 0.479320183101, 0.485149940056, 0.491020849848,
  0.496932995061, 0.502886458033, 0.508881320855, 0.514917665377, 0.520995573204, 0.527115125706,
  0.533276404011, 0.539479489012, 0.54572446137, 0.552011401512, 0.558340389634, 0.564711505705,
  0.571124829465, 0.57758044043, 0.584078417891, 0.590618840919, 0.597201788364, 0.603827338855,
  0.610495570808, 0.61720656242, 0.623960391675, 0.630757136346, 0.637596873994, 0.644479681971,
  0.65140563742, 0.658374817279, 0.665387298282, 0.672443156958, 0.679542469633, 0.686685312435,
  0.693871761292, 0.701101891933, 0.708375779892, 0.715693500506, 0.723055128922, 0.73046074009,
  0.737910408773, 0.74540420954, 0.752942216776, 0.760524504675, 0.768151147248, 0.775822218317,
  0.783537791526, 0.791297940333, 0.799102738014, 0.806952257669, 0.814846572216, 0.822785754396,
  0.830769876775, 0.838799011741, 0.84687323151, 0.854992608124, 0.863157213454, 0.871367119199,
  0.879622396888, 0.887923117882, 0.896269353374, 0.904661174391, 0.913098651793, 0.921581856277,
  0.930110858375, 0.938685728458, 0.947306536733, 0.955973353249, 0.964686247894, 0.973445290398,
  0.982250550333, 0.991102097114, 1,
];

export { SRGB_DECODE };

// Linear [0,1] -> the nearest sRGB byte. Binary search over the decode table's midpoints:
// comparisons and one addition/division on frozen constants, so the result is identical on
// every machine.
export function linearToSrgbByte(x) {
  const v = clamp01(x);
  let lo = 0;
  let hi = 255;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (v < (SRGB_DECODE[mid] + SRGB_DECODE[mid + 1]) / 2) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

// Linear [0,1] -> byte with NO transfer curve. Used for normal + ORM.
export const linearByte = (x) => Math.round(clamp01(x) * 255);

// --- evaluation ---------------------------------------------------------------

// Run a surface program over a size x size grid. Returns flat Float64Arrays; the caller
// turns them into maps. Sampling is at texel CENTRES ((i+0.5)/size), which keeps the
// field's period aligned to the tile and is what makes the wrap seam exact.
export function evaluateSurface({ program, params, size, seed }) {
  const prog = PROGRAMS[program];
  if (!prog) throw new Error(`unknown surface program "${program}"`);
  const p = resolveParams(program, params);
  const n = size * size;
  const albedo = new Float64Array(n * 3);
  const height = new Float64Array(n);
  const rough = new Float64Array(n);
  const metal = new Float64Array(n);
  const aoBase = new Float64Array(n);
  const out = { rgb: [0, 0, 0], h: 0, rough: 0, metal: 0, ao: 1 };
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      prog.fn((x + 0.5) / size, v, p, size, seed | 0, out);
      albedo[i * 3] = out.rgb[0];
      albedo[i * 3 + 1] = out.rgb[1];
      albedo[i * 3 + 2] = out.rgb[2];
      height[i] = clamp01(out.h);
      rough[i] = clamp01(out.rough);
      metal[i] = clamp01(out.metal);
      aoBase[i] = clamp01(out.ao);
    }
  }
  return { albedo, height, rough, metal, aoBase, params: p };
}

// --- height -> normal ----------------------------------------------------------

const wrap = (i, n) => (i < 0 ? i + n : i >= n ? i - n : i);

// Sobel gradient of the height field, sampled with WRAP-AROUND, so the derived normal is
// as seamless as the height it came from. Returns unit vectors in the OpenGL tangent-space
// convention (+X right, +Y UP in image space, +Z out) — the convention Godot's
// StandardMaterial3D, three.js MeshStandardMaterial and Unity's Lit shader all expect.
export function heightToNormal(height, size, { reliefM, worldSizeM }) {
  const texelM = worldSizeM / size;
  const scale = reliefM / (8 * texelM); // /8 folds in the Sobel kernel weight sum
  const nrm = new Float64Array(size * size * 3);
  for (let y = 0; y < size; y++) {
    const ym = wrap(y - 1, size) * size;
    const y0 = y * size;
    const yp = wrap(y + 1, size) * size;
    for (let x = 0; x < size; x++) {
      const xm = wrap(x - 1, size);
      const xp = wrap(x + 1, size);
      const h00 = height[ym + xm];
      const h10 = height[ym + x];
      const h20 = height[ym + xp];
      const h01 = height[y0 + xm];
      const h21 = height[y0 + xp];
      const h02 = height[yp + xm];
      const h12 = height[yp + x];
      const h22 = height[yp + xp];
      const gx = (h20 + 2 * h21 + h22 - (h00 + 2 * h01 + h02)) * scale;
      const gy = (h02 + 2 * h12 + h22 - (h00 + 2 * h10 + h20)) * scale;
      // nx = -dh/dx, ny = +dh/dy_image (image y grows DOWN, tangent Y grows UP), nz = 1.
      const len = Math.sqrt(gx * gx + gy * gy + 1);
      const i = (y0 + x) * 3;
      nrm[i] = -gx / len;
      nrm[i + 1] = gy / len;
      nrm[i + 2] = 1 / len;
    }
  }
  return nrm;
}

// --- cavity AO -----------------------------------------------------------------

// Separable box blur with wrap-around. Radius in texels.
function blurWrap(src, size, radius) {
  const tmp = new Float64Array(size * size);
  const dst = new Float64Array(size * size);
  const w = 2 * radius + 1;
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      let s = 0;
      for (let k = -radius; k <= radius; k++) s += src[row + wrap(x + k, size)];
      tmp[row + x] = s / w;
    }
  }
  for (let x = 0; x < size; x++) {
    for (let y = 0; y < size; y++) {
      let s = 0;
      for (let k = -radius; k <= radius; k++) s += tmp[wrap(y + k, size) * size + x];
      dst[y * size + x] = s / w;
    }
  }
  return dst;
}

// Two-scale cavity occlusion: a texel sitting below its local neighbourhood is occluded.
// Cheap, wrap-safe, and enough for a greybox-plus set — it is NOT a ray-traced bake.
export function cavityAo(height, size, { fine = 3, broad = 12, strength = 1.7 } = {}) {
  const bf = blurWrap(height, size, Math.max(1, Math.min(fine, size >> 2)));
  const bb = blurWrap(height, size, Math.max(1, Math.min(broad, size >> 2)));
  const ao = new Float64Array(size * size);
  for (let i = 0; i < ao.length; i++) {
    const df = Math.max(0, bf[i] - height[i]);
    const db = Math.max(0, bb[i] - height[i]);
    ao[i] = clamp01(1 - strength * (df * 0.55 + db * 0.45));
  }
  return ao;
}

// --- encoding ------------------------------------------------------------------

// png-codec always takes flat RGBA in and writes colorType 2 (RGB, no alpha) out.
function rgbaFrom(size, fill) {
  const buf = Buffer.alloc(size * size * 4, 255);
  for (let i = 0; i < size * size; i++) fill(i, buf, i * 4);
  return buf;
}

export function albedoRgba(albedo, size) {
  return rgbaFrom(size, (i, b, o) => {
    b[o] = linearToSrgbByte(albedo[i * 3]);
    b[o + 1] = linearToSrgbByte(albedo[i * 3 + 1]);
    b[o + 2] = linearToSrgbByte(albedo[i * 3 + 2]);
  });
}

export function normalRgba(nrm, size) {
  return rgbaFrom(size, (i, b, o) => {
    b[o] = linearByte(nrm[i * 3] * 0.5 + 0.5);
    b[o + 1] = linearByte(nrm[i * 3 + 1] * 0.5 + 0.5);
    b[o + 2] = linearByte(nrm[i * 3 + 2] * 0.5 + 0.5);
  });
}

export function ormRgba(ao, rough, metal, size) {
  return rgbaFrom(size, (i, b, o) => {
    b[o] = linearByte(ao[i]);
    b[o + 1] = linearByte(rough[i]);
    b[o + 2] = linearByte(metal[i]);
  });
}

// The PORTABLE determinism token. PNG file bytes depend on the zlib build Node was
// compiled against; the PIXEL payload does not. Two machines that agree on this hash
// produced the same texture, whatever their deflate emitted.
export const pixelHash = (rgba) => createHash("sha256").update(rgba).digest("hex");

export const toPng = (rgba, size) =>
  encodePng({ width: size, height: size, data: rgba, colorType: 2 });
