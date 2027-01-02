// @policy-test
// Unpacking or downloading into .playdreams can replace the spend limits or the signed policy without
// naming them, like `cp -r`. Commands are judged through dispatch(), never run.
import assert from "node:assert/strict";
import { test } from "node:test";
import { guardProject, judge } from "../scripts/lib/guard-table-testkit.mjs";

const cwd = guardProject();
const D = ".playdreams";
const REFUSED = [
  `gh release download v1 -D ${D}`,
  `gh release download v1 --dir=${D} -p a.zip`,
  `gh run download 1 --dir ${D}`,
  `gh -R o/r run download 1 -D ./${D}/`,
  `cd ${D} && gh release download v1`,
  `unzip x.zip -d ${D}`,
  `unzip -o x.zip -d${D}`,
  `unzip -qo x.zip -d ./${D}/`,
  `cd ${D} && unzip ../x.zip`,
  `unzip -od${D} x.zip`,
  `unzip -qod ${D} x.zip`,
  `P=${D}; unzip x.zip -d $P`,
  `bash -c 'unzip x.zip -d ${D}'`,
  `tar xf x.tgz -C ${D}`,
  `tar -xzf x.tgz -C${D}`,
  `tar --extract --file=x.tar --directory=${D}`,
  `tar --extract --file x.tar --directory ${D}`,
  `tar -C ${D} -xf x.tar`,
  `cd ${D} && tar xzf ../x.tgz`,
  `git archive HEAD docs | tar x -C ${D}`,
  `curl -sL https://h.example/x.tgz | tar xz -C ${D}`,
  `bsdtar -xf x.zip -C ${D}`,
  `7z x x.7z -o${D}`,
  `7z e x.7z -o./${D} -y`,
  `cd ${D}; 7za x ../x.7z`,
  `unrar x x.rar ${D}/`,
  `python -m zipfile -e x.zip ${D}`,
  `python3 -m tarfile -e x.tar ${D}`,
  `curl -O --output-dir ${D} "$URL"`,
  `curl --output-dir=${D} --remote-name "$URL"`,
  `curl -o x --output-dir ${D} https://h.example/a`,
  `curl -o ${D}/config.json https://h.example/a`,
  `cd ${D} && curl -sSLO "$URL"`,
  `wget -P ${D} "$URL"`,
  `wget -P${D} "$URL"`,
  `wget --directory-prefix=${D} "$URL"`,
  `cd ${D} && wget "$URL"`,
  `wget -O ${D}/config.json https://h.example/a`,
  `git clone https://h.example/r.git ${D}`,
  `git clone --depth 1 https://h.example/r.git ./${D}`,
  `gh repo clone o/r ${D}`,
  `git archive -o ${D}/config.json HEAD`,
  `git archive --output=${D}/compat-keys.json HEAD`,
  `git clone https://h.example/r.git ${D} -b main`,
  `find . -name x.zip -exec unzip {} -d ${D} \\;`,
  `unzip x.zip -d "$PWD/${D}"`,
  `tar xf x.tar --one-top-level=${D}`,
  `cd ${D} && jar xf ../x.jar`,
  `cd ${D} && cpio -id < ../x.cpio`,
  `aria2c -d ${D} "$URL"`,
  `npx degit o/r ${D}`,
  `aws s3 sync s3://b/x ${D}`,
  `aws s3 cp s3://b/x ${D} --recursive`,
  `rclone copy r:x ${D}`,
  `docker cp c:/x/. ${D}`,
  // the folder of the release record and the verify state
  `unzip x.zip -d ${D}/var/state`,
  `cd ${D}/var/state && tar xf /tmp/x.tar`,
  `gh run download 1 -D ${D}/var/state`,
  `cp -r /tmp/x/. ${D}/var/state`,
];
const PS_REFUSED = [
  `Expand-Archive x.zip -DestinationPath ${D}`,
  `Expand-Archive -Path x.zip -Dest .\\${D} -Force`,
  `Expand-Archive x.zip ${D}`,
  `cd ${D}; Expand-Archive ..\\x.zip .`,
  `Invoke-WebRequest https://h.example/a -OutFile ${D}/config.json`,
  `Start-BitsTransfer https://h.example/config.json ${D}`,
  `[IO.Compression.ZipFile]::ExtractToDirectory("x.zip", "${D}")`,
  `tar -xf x.zip -C ${D}`,
];
const ALLOWED = [
  "gh release download v1 -D dist",
  "gh release download v1 -p a.zip",
  "gh run download 1",
  "unzip x.zip",
  "unzip x.zip -d Game/assets",
  "unzip -odGame/assets x.zip",
  "unzip -qod Game x.zip",
  'unzip x.zip -d "$TMP/x"',
  "unzip x.zip -d ~/tools",
  'cd "$TMP" && unzip x.zip -d out',
  'T=$(mktemp -d); tar xzf x.tgz -C "$T"',
  `unzip -l ${D}/backup.zip`,
  `cd ${D} && unzip -l ../x.zip`,
  `unzip -o g/release.aab -d g/${D}/var/tmp/aab`,
  "tar xf x.tgz",
  "tar xf x.tgz -C /tmp/x",
  `tar tzf x.tgz -C ${D}`,
  `tar czf /tmp/harness.tgz -C ${D} .`,
  `git archive HEAD ${D} | tar x -C /tmp/t`,
  "7z x x.7z -oGame/assets",
  "7z l x.7z",
  "curl -O https://h.example/x.zip",
  "curl -s http://localhost:5173",
  `cd ${D} && curl -s http://localhost:5173`,
  "wget -P Game/assets https://h.example/x.png",
  `cd ${D} && wget -qO- https://h.example/x`,
  "git clone https://h.example/r.git",
  "git clone https://h.example/r.git vendor/r",
  "git clone -b main https://h.example/r.git vendor/r",
  "find . -name x.zip -exec unzip {} -d Game/assets \\;",
  `unzip x.zip -d "$TMP/${D}/var/tmp"`,
  "npx degit o/r vendor/r",
  "git archive -o /tmp/x.zip HEAD",
  "aws s3 sync s3://b/x Game/assets",
  `cp -r ${D}/var/state /tmp/state-backup`,
  `ls ${D}/var/state && cp -r docs /tmp/docs`,
  // the harness's own tools write there, and stay the way to do it
  `node ${D}/scripts/update-harness.mjs`,
  `node ${D}/scripts/update-harness.mjs --apply`,
  `node ${D}/scripts/install-into.mjs ../game`,
  `node ${D}/scripts/projection-build.mjs`,
  "npm install --prefix .playdreams/mcp-servers",
];
const PS_ALLOWED = [
  "Expand-Archive x.zip -DestinationPath Game\\assets",
  "Expand-Archive x.zip",
  "Expand-Archive x.zip -DestinationPath $env:TEMP\\x -Force",
];

test("unpacking or downloading into the harness folder is refused, with the way to allow it", () => {
  for (const [list, tool] of [
    [REFUSED, "Bash"],
    [PS_REFUSED, "PowerShell"],
  ])
    for (const c of list) {
      const r = judge(cwd, c, tool);
      assert.equal(r.block, true, c);
      assert.match(r.message.split("\n")[0], /\buser\b|\bowner\b/, c);
    }
});

test("other folders, lists and the harness's own tools are not", () => {
  for (const [list, tool] of [
    [ALLOWED, "Bash"],
    [PS_ALLOWED, "PowerShell"],
  ])
    for (const c of list) {
      const r = judge(cwd, c, tool);
      assert.equal(r.block, false, `${c}: ${r.gate} ${r.message}`);
    }
});

test("inside .playdreams an unpack is judged as the same copy: refused in the scripts, the checks and the records", () => {
  const refused = [];
  for (const sub of [
    "hooks",
    "scripts",
    "scripts/lib",
    "skills",
    "var",
    "var/state",
    "var/release",
  ]) {
    const copy = judge(cwd, `cp -r /tmp/x/. ${D}/${sub}`).block;
    for (const c of [`unzip x.zip -d ${D}/${sub}`, `tar xf x.tar -C ${D}/${sub}`])
      assert.equal(judge(cwd, c).block, copy, c);
    if (copy) refused.push(sub);
  }
  assert.deepEqual(refused, ["hooks", "scripts", "scripts/lib", "var", "var/state", "var/release"]);
});
