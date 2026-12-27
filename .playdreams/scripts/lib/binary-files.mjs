// Files the installer compares by their raw bytes. Text is normalized before hashing (BOM, CRLF,
// outer whitespace), and decoding a binary as UTF-8 turns every invalid byte into the same
// replacement character: two different models can then share one hash, and a changed one reads as
// stock. A known binary extension is hashed as it is and never enters a text merge.
// The text hash is injected (hashContent): importing install-into.mjs here would close a cycle.
import { createHash } from "node:crypto";

const BINARY_RE =
  /\.(png|jpe?g|webp|gif|ico|bmp|tga|tiff?|psd|exr|hdr|ktx2?|dds|basis|glb|fbx|blend|bin|wasm|node|dll|so|dylib|exe|onnx|task|tflite|ttf|otf|woff2?|mp3|ogg|wav|flac|m4a|mp4|webm|mov|zip|gz|tgz|7z|pdf|pck|res|scn|unitypackage)$/i;

export const isBinaryPath = (rel) => BINARY_RE.test(String(rel));

/** The managed hash of a file's content: raw bytes for a binary path, else `hashText(text)`. */
export function hashFile(rel, data, hashText) {
  if (!isBinaryPath(rel)) return hashText(String(data));
  return createHash("sha256").update(data).digest("hex");
}
