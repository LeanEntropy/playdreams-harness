// Where a command that otherwise only reads may put its output: a scratch folder, or a plain new file of
// the project. For only-reads.mjs. Pure, no fs.
const SCRATCH =
  /^(?:\/(?:var\/|private\/)?tmp\/|\$\{?(?:TMPDIR|TEMP|TMP)(?::-\/tmp)?\}?\/|(?:[A-Za-z]:|\/[a-z])[\\/]Users[\\/][^\\/]+[\\/]AppData[\\/]Local[\\/]Temp[\\/])/i;
const SCRATCH_DIR = /^(?:\/(?:var\/|private\/)?tmp|\$\{?(?:TMPDIR|TEMP|TMP)(?::-\/tmp)?\}?)$/;

/** A text with the variables that are known in it. */
export const fill = (path, vars) =>
  path.replace(/\$\{(\w+)\}|\$(\w+)/g, (all, a, b) => vars.get(a ?? b) ?? all);
/** In a scratch folder. A variable may stand for a name below it. */
export const inScratch = (path, { vars, cwd }) => {
  const p = fill(path, vars);
  // A project that itself stands in a temporary folder is no scratch folder.
  const fold = (x) =>
    `${x
      .replaceAll("\\", "/")
      .replace(/^\/([a-z])\//i, "$1:/")
      .replace(/\/+$/, "")}/`.toLowerCase();
  if (
    cwd &&
    (fold(p).startsWith(fold(cwd)) || (fold(cwd).startsWith(fold(p)) && !SCRATCH_DIR.test(p)))
  )
    return false;
  return (SCRATCH.test(p) || SCRATCH_DIR.test(p)) && !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(p);
};
/** Where output may go: nowhere, a scratch folder, or a plainly named file that is no hidden one's. */
export const mayWrite = (path, state) =>
  /^(?:\/dev\/(?:null|stdout|stderr|tty)|nul)$/i.test(path) ||
  inScratch(path, state) ||
  (!state.moved && /^(?:[\w-][\w.-]*\/)*[\w-][\w-]*\.(?:txt|log|diff|patch|tsv|csv)$/i.test(path));
