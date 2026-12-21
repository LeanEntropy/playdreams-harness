// The live routes' JSON body reader: a JSON object of at most `maxBody` characters, else null.
export function readJson(req, maxBody) {
  return new Promise((resolve) => {
    let buf = "";
    let over = false;
    req.setEncoding("utf8");
    req.on("data", (c) => {
      buf += c;
      if (buf.length > maxBody) over = true;
    });
    req.on("end", () => {
      if (over) return resolve(null);
      try {
        const v = JSON.parse(buf || "{}");
        resolve(v && typeof v === "object" && !Array.isArray(v) ? v : null);
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}
