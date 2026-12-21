// Test fixture (no tests here): make a temp root pass inHarnessDevRepo, for the owner-side verbs.
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { DEV_GUIDE } from "./dev-repo.mjs";

export function markAsDevRepo(root, fsLike = nodeFs) {
  const put = (rel, text) => {
    fsLike.mkdirSync(dirname(join(root, rel)), { recursive: true });
    fsLike.writeFileSync(join(root, rel), text);
  };
  put("package.json", JSON.stringify({ name: "playdreams-harness" }));
  put(".playdreams/personas/.keep", "");
  put(DEV_GUIDE, "# dev\n");
  put(
    ".git/config",
    '[remote "origin"]\n\turl = https://github.com/playdreams-org/playdreams-harness-dev.git\n',
  );
}
