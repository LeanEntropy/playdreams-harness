import { readFileSync } from "node:fs";

// Optional development host integration. Source files and production builds
// stay untouched. Only an explicitly configured model request can opt in.
export function webPreview({modulePath, legacyCall, id, manifestURL}) {
  if (!modulePath || !legacyCall || !manifestURL || !/^[a-z][a-z0-9-]{0,47}$/.test(id))
    throw Error("Missing preview binding");
  const consumer = readFileSync(new URL("./load-character.mjs",import.meta.url),"utf8");
  return {
    name:"character-manifest-preview", apply:"serve", enforce:"pre",
    transform(source, path) {
      if (path.split("?")[0].replaceAll("\\","/") !== modulePath.replaceAll("\\","/")) return;
      const call = "loader.loadAsync("+JSON.stringify(legacyCall)+")";
      if (source.split(call).length !== 2) throw Error("Expected one legacy load");
      const flag = 'new URLSearchParams(location.search).get("characterManifest")==="1"';
      const load = 'loadCharacter('+JSON.stringify(id)+',"default",loader,new URL('+
        JSON.stringify(manifestURL)+',document.baseURI)).then(model=>previewCharacter=model)';
      return consumer+"\nexport let previewCharacter;\n"+source.replace(call,()=> "("+flag+" ? "+load+" : "+call+")");
    }
  };
}
