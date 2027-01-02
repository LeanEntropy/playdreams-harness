// Windows' own tools by their full path. A bare name would let Windows look in the current folder
// first, which can be a game project, and SystemRoot is an environment variable that a caller or a
// project's settings could change. The folder comes from the Windows kernel itself instead.
//   systemTool("icacls") -> { file, options: { cwd, env, windowsHide } }   throws when it is not there
import { lstatSync, realpathSync } from "node:fs";
import { win32 } from "node:path";

const KERNEL_ROOT = "\\\\?\\GLOBALROOT\\SystemRoot";
const TOOLS = {
  icacls: "icacls.exe",
  netstat: "netstat.exe",
  taskkill: "taskkill.exe",
  powershell: "WindowsPowerShell\\v1.0\\powershell.exe",
};

export function systemTool(
  name,
  { env = process.env, root = () => realpathSync.native(KERNEL_ROOT), stat = lstatSync } = {},
) {
  const refuse = () => Error(`Windows' own ${name} was not found`);
  let folder;
  try {
    folder = root();
  } catch {
    throw refuse();
  }
  const cwd = win32.join(folder, "System32");
  const file = win32.join(cwd, TOOLS[name] ?? "");
  if (
    !TOOLS[name] ||
    !/^[a-z]:\\/i.test(folder) ||
    !stat(file, { throwIfNoEntry: false })?.isFile()
  )
    throw refuse();
  const own = {
    SystemRoot: folder,
    windir: folder,
    PSModulePath: win32.join(cwd, "WindowsPowerShell\\v1.0\\Modules"),
  };
  const replaced = new Set(Object.keys(own).map((k) => k.toUpperCase()));
  const rest = Object.entries(env).filter(([k]) => !replaced.has(k.toUpperCase()));
  return {
    file,
    options: { cwd, env: { ...Object.fromEntries(rest), ...own }, windowsHide: true },
  };
}
