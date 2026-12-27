// The verbs that write nothing, the command xargs runs, and the files a .NET call writes, for
// shell-write-targets.mjs and secret-operands.mjs. Pure, no spawn, no fs.
const words = (s) => new Set(s.trim().split(/\s+/));

// Verbs that write or run nothing under any flag. Not here: ag/ack (--pager, ack --output runs
// Perl), most (an interactive pager); xxd, base64, less, more, rg, file go through readerFlags.
export const READERS = words(
  "cat tac nl head tail strings od hexdump type gc get-content gi get-item gci get-childitem " +
    "dir ls wc stat du diff cmp comm cut tr column md5sum sha1sum sha256sum sha512sum shasum " +
    "get-filehash test-path resolve-path grep egrep fgrep select-string sls echo printf " +
    "write-output write-host realpath readlink basename dirname which where get-command pwd true " +
    "false test [ [[ convertfrom-json measure-object select-object where-object where ? " +
    "get-process gps ps get-service gsv get-date get-ciminstance gcim sort-object format-table ft " +
    "format-list fl out-string out-host",
);

/** The command xargs runs for each input, or null when an option is not a plain one. */
export function xargsCommand(ops) {
  let i = 0;
  while (ops[i]?.startsWith("-")) {
    if (/^-(?:[0rt]+|[InLP].+)$/.test(ops[i])) i++;
    else if (/^-[InLP]$/.test(ops[i])) i += 2;
    else return null;
  }
  return ops.slice(i);
}

const DOTNET =
  /\[(?:System\.)?IO\.(?:File|FileInfo|StreamWriter)\]::(?:Write|Append|Create|Delete|Copy|Move|Replace|Open|new)\w*\(([^)]*)\)/gi;
const ITEM = /\(\s*(?:get-item|gi)\s+(?:-\w+\s+)?([^()|;]+?)\s*\)\.(?:Delete|MoveTo|Encrypt)\b/gi;
const bareWord = (x) => x.trim().replace(/^["']|["']$/g, "");
/** The paths given to a .NET file-writing call in PowerShell, `(Get-Item x).Delete()` included. */
export const dotnetTargets = (cmd) => [
  ...[...String(cmd).matchAll(DOTNET)].flatMap((m) => m[1].split(",").map(bareWord)),
  ...[...String(cmd).matchAll(ITEM)].map((m) => bareWord(m[1])),
];
const CHANGES =
  /\[(?:System\.)?IO\.File\]::(Write|Append|Create|Delete|OpenWrite|Copy|Move|Replace)\w*\(([^)]*)\)/gi;
/** The same without the file a copy only reads. */
export const dotnetChanges = (cmd) => [
  ...[...String(cmd).matchAll(CHANGES)].flatMap(([, call, args]) => {
    const [a, b] = args.split(",").map(bareWord);
    return /^copy$/i.test(call) ? [b] : /^(?:move|replace)$/i.test(call) ? [a, b] : [a];
  }),
  ...[...String(cmd).matchAll(ITEM)].map((m) => bareWord(m[1])),
];
