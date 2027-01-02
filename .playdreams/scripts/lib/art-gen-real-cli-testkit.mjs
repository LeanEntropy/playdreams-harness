// art-gen through the REAL generator CLI child with the network stubbed by a preload: `sent()` lists
// every POST the child made, i.e. every call that would have been paid.
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnGenerateCli } from "../sprite-studio-image-run.mjs";
import { jobRig, scenePng } from "./art-gen-job-testkit.mjs";
import { spawn } from "./env-child.mjs";

const HARNESS = fileURLToPath(new URL("../..", import.meta.url));
// The rig holds the scripts through a link, so the child belongs to the rig like an install.
export const KEYS = { OPENAI_API_KEY: "o", GEMINI_API_KEY: "g", RUNCOMFY_TOKEN: "r" };
const LINKED = ["--preserve-symlinks", "--preserve-symlinks-main"];

/** A rig whose generator is the real CLI; every POST it makes is counted in `posts`. */
export function realCliRig(image = scenePng()) {
  const r = jobRig("art-gen-real-");
  const posts = join(r.repoRoot, "posts.log");
  const stub = join(r.repoRoot, "stub.mjs");
  const b64 = image.toString("base64");
  // Every provider's happy path; a paid call is a POST.
  writeFileSync(
    stub,
    `import { appendFileSync } from "node:fs";
const png = Buffer.from(${JSON.stringify(b64)}, "base64");
const json = (x) => new Response(JSON.stringify(x), { status: 200 });
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (init?.method === "POST") {
    appendFileSync(${JSON.stringify(posts)}, u + "\\n");
    if (u.includes("openai.com")) return json({ data: [{ b64_json: png.toString("base64") }] });
    if (u.includes("googleapis"))
      return json({ candidates: [{ content: { parts: [
        { inline_data: { mime_type: "image/png", data: png.toString("base64") } }] } }] });
    return json({ request_id: "r-1" });
  }
  if (u.endsWith("/status")) return json({ status: "completed" });
  if (u.endsWith("/result")) return json({ output: { image: "http://img/p" } });
  return new Response(png, { status: 200 });
};\n`,
  );
  for (const d of ["scripts", "ui-schemas"])
    symlinkSync(join(HARNESS, d), join(r.repoRoot, ".playdreams", d), "junction");
  r.studio.runCli = (x) =>
    spawnGenerateCli({
      ...x,
      spawnFn: (exe, argv, opts) =>
        spawn(exe, [...LINKED, "--import", pathToFileURL(stub).href, ...argv], {
          ...opts,
          env: { ...opts.env, ...KEYS },
        }),
    });
  const sent = () => (existsSync(posts) ? readFileSync(posts, "utf8").trim().split("\n") : []);
  return { r, sent };
}
