// Test fixture (not a test): a throwaway git repo with the overflow directory, local config pinned
// so the developer's global git settings (autocrlf, signing) never leak into an assertion.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MEMORY_OVERFLOW_DIR } from "../paths.mjs";
import { execFileSync } from "./env-child.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export function overflowRepo({ autocrlf = "false" } = {}) {
  const root = makeTempDir("pd-ovf-repo-");
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", autocrlf);
  mkdirSync(join(root, MEMORY_OVERFLOW_DIR), { recursive: true });
  const path = (name) => `${MEMORY_OVERFLOW_DIR}/${name}`;
  const put = (name, content) => writeFileSync(join(root, path(name)), content);
  const commitAll = (msg = "c") => {
    git("add", "-A");
    git("commit", "-q", "-m", msg);
  };
  return { root, git, put, path, commitAll };
}
