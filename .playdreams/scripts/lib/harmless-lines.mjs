// The whole lines harmless-shapes.mjs accepts as they stand: reading a CI variable, one value of the
// settings file, a count of files, a search of the process list. Nothing else fits in them.
const CI =
  "(?:GITHUB_ACTIONS|GITHUB_EVENT_NAME|GITHUB_RUN_ID|GITHUB_RUN_ATTEMPT|GITHUB_ACTOR|PLAYDREAMS_RELEASE_ENVIRONMENT)";
const SAY = String.raw`echo [\w "'-]+`;
// Reading a CI variable, in full: nothing else fits in these.
export const CI_READS = [
  `printenv ${CI}`,
  String.raw`env \| grep ${CI}`,
  String.raw`\[ "\$${CI}" = "?\w+"? \](?: && ${SAY})?(?: \|\| ${SAY})?`,
  String.raw`node -e "console\.log\(process\.env\.${CI}\)"`,
  String.raw`node -p "process\.env\.${CI}(?: ===? '\w+')?"`,
  String.raw`python3? -c "import os; ?print\(os\.environ\.get\('${CI}'\)\)"`,
].map((s) => new RegExp(`^${s}$`));
// One value of the settings file, printed.
export const CONFIG_READ =
  /^python3? -c "import json; ?print\(json\.load\(open\('\.playdreams\/config\.json'\)\)(?:\['\w+'\])*\)"$/;
export const PS_SHAPES = [
  /^Get-CimInstance Win32_Process \| Where-Object \{ \$_\.(?:CommandLine|Name) -(?:match|like) '[\w.* -]+' \} \| (?:Select-Object|Format-Table) (?:ProcessId|Name|CommandLine)(?:, ?(?:ProcessId|Name|CommandLine))*$/i,
  new RegExp(
    String.raw`^if \(\$env:${CI}(?: -eq "\w+")?\) \{ "\w+" \}(?: else \{ "\w+" \})?$`,
    "i",
  ),
  /^(?:Get-ChildItem|gci) [\w.*\\/-]+ \| Measure-Object(?: -Line)?$/i,
];
