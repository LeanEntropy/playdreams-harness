// Pure builder for the manual-upload BUNDLE — the shared foundation Tiers 1-lite/2/3 all consume
// (see _store-deployment.md "Three ways to publish"). Given a store spec, a release flow, and the
// on-disk `present` shape store-deploy.gatherPresent collected, it produces the FILE CONTENTS + a
// copy/write plan for a publish-ready folder (listing text, image slots, checklist, machine report).
// No I/O here — store-deploy.mjs does the mkdir/copy/write. Everything is deterministic + unit-tested.
import path from "node:path";
import {
  checkAsset,
  checkTextField,
  evaluateChecklist,
  flowAssets,
  flowConsole,
  flowFields,
} from "./store-spec.mjs";

const MARK = {
  ok: "[V]",
  missing: "[X]",
  fail: "[X]",
  override: "[V]",
  "absent-optional": "[ ]",
  manual: "[ ]",
};

export function fieldLabel(f) {
  return f.label ?? f.key;
}

// Pure: map a release-verify verdict (verifyForUpload's result shape, or null) into the runtime-launch
// checklist status evaluateChecklist consumes. Play Android only — other stores have no Android launch
// gate. A null verdict means NO binary is in scope (a listing-only bundle/validate), so there is no
// launch gate to apply and no item is added; when a binary IS present its verdict arrives corroborated
// (ok) or fail-closed (not ok ⇒ "fail", which blocks).
export function runtimeLaunchStatus(spec, verification) {
  if (spec.store !== "play") return null;
  if (!verification) return null;
  return verification.ok
    ? { status: "ok", detail: verification.reason ?? "release-verify passed" }
    : { status: "fail", detail: verification.reason ?? "release-verify not satisfied" };
}

// Pure: the prominent verification banner CHECKLIST.md leads with when a BINARY is in the bundle (Play
// Android only). A passing verdict stamps the artifact hash + verdict + device-screenshot path; a
// present-but-unverified binary shouts NOT VERIFIED — DO NOT UPLOAD so a hand-upload can't quietly ship
// it. A bundle with NO binary carries no banner (its BINARY-TODO + readyToUpload:false already say so).
function verificationBanner(spec, verification) {
  if (spec.store !== "play" || !verification) return [];
  if (verification.ok) {
    return [
      "## [V] RELEASE VERIFIED — safe to upload",
      `- artifact sha256: ${verification.artifactHash ?? "(unrecorded)"}`,
      `- verdict: ${verification.reason ?? "verified"}`,
      `- device screenshot: ${verification.screenshotPath ?? "(none recorded)"}`,
      "",
    ];
  }
  return [
    "## [X] NOT VERIFIED — DO NOT UPLOAD",
    "",
    "This binary has NO passing release-verify record. Do NOT upload it to any Play track — it risks",
    "shipping an unlaunchable or blank build (the exact failure this gate exists to stop).",
    `- reason: ${verification?.reason ?? "no release-verify evidence recorded"}`,
    `- artifact sha256: ${verification?.artifactHash ?? "(no binary / unhashed)"}`,
    "- To clear: run the Tier 0 manifest gate + Tier 1 launch/render smoke + human-on-device ack,",
    "  then re-run `store-deploy bundle` so this bundle can flip to VERIFIED.",
    "",
  ];
}

// Pure: the union of every locale that has ANY field text; defaults to en-US when nothing is provided.
export function localesOf(present) {
  const set = new Set();
  for (const f of Object.values(present.fields ?? {}))
    for (const l of Object.keys(f.locales ?? {})) set.add(l);
  return set.size ? [...set].sort() : ["en-US"];
}

// Pure: a one-line human-readable requirement for an image slot (size/format/alpha/count).
export function assetRequirement(a) {
  if (a.inBinary)
    return `${a.format} — ships IN the app binary (not a console upload); ${a.note ?? ""}`.trim();
  const parts = [];
  const sizes = a.sizes ?? (a.width ? [[a.width, a.height]] : null);
  if (sizes)
    parts.push(
      `size ${sizes.map((s) => s.join("x")).join(" or ")} px (portrait; landscape = transposed)`,
    );
  if (a.minDim || a.maxDim)
    parts.push(`min side ${a.minDim ?? "?"}px / max side ${a.maxDim ?? "?"}px`);
  if (a.maxAspect) parts.push(`aspect <= ${a.maxAspect}:1`);
  if (a.format) parts.push(a.format);
  if (a.alpha === false) parts.push("NO alpha channel");
  else if (a.alpha === true) parts.push("alpha OK");
  const [min, max] = a.count ?? [a.required ? 1 : 0, Infinity];
  parts.push(`count ${min}${max === Infinity ? "+" : `-${max}`}`);
  return parts.join(", ");
}

// Pure: the annotated content of one listing .txt (header carries the char count vs the spec limit).
export function listingFileContent({ label, locale, text, maxChars }) {
  const chars = [...(text ?? "").replace(/\s+$/, "")].length;
  const budget = maxChars ? `${chars}/${maxChars}` : `${chars} chars`;
  const flag = maxChars && chars > maxChars ? "   [X] OVER LIMIT" : "";
  return `# ${label} — ${budget}${flag}\n# locale: ${locale}\n\n${(text ?? "").replace(/\s+$/, "")}\n`;
}

// Pure: one file per field per provided locale, each annotated. Fields with no text are listed as TODO.
export function listingPlan(spec, flow, present) {
  const files = [];
  for (const f of flowFields(spec, flow)) {
    const locs = present.fields?.[f.key]?.locales ?? {};
    const locales = Object.keys(locs);
    if (locales.length === 0) {
      files.push({
        path: `listing/${f.key}.TODO.txt`,
        key: f.key,
        locale: null,
        required: !!f.required,
        content: `# ${fieldLabel(f)} — 0/${f.maxChars ?? "?"}   [ ] ${f.required ? "REQUIRED — not provided" : "optional — not provided"}\n\n`,
      });
    } else {
      for (const loc of locales) {
        const text = locs[loc].text ?? "";
        files.push({
          path: `listing/${loc}/${f.key}.txt`,
          key: f.key,
          locale: loc,
          required: !!f.required,
          content: listingFileContent({
            label: fieldLabel(f),
            locale: loc,
            text,
            maxChars: f.maxChars,
          }),
        });
      }
    }
  }
  return files;
}

// Pure: the single COPY-PASTE.md — every field in console order, per locale, labeled as the console names it.
export function copyPasteMarkdown(spec, flow, present) {
  const fields = flowFields(spec, flow);
  const locales = localesOf(present);
  const L = [
    `# COPY-PASTE — ${spec.displayName} listing (${flow})`,
    "",
    "Paste each field into the box the console names below. Char counts are shown vs the store limit;",
    "an [X] flags an over-limit value — trim before pasting.",
    "",
  ];
  for (const loc of locales) {
    L.push(`## Locale: ${loc}`, "");
    for (const f of fields) {
      const chk = present.fields?.[f.key]?.locales?.[loc];
      const text = chk?.text ?? "";
      const chars = chk ? [...text.replace(/\s+$/, "")].length : 0;
      const budget = f.maxChars ? `${chars}/${f.maxChars}` : `${chars} chars`;
      const flag =
        f.maxChars && chars > f.maxChars
          ? "  [X] OVER"
          : chk
            ? "  [V]"
            : f.required
              ? "  [X] REQUIRED — missing"
              : "  [ ] optional";
      L.push(`### ${fieldLabel(f)}  (${budget})${flag}`);
      L.push(
        "```",
        text.replace(/\s+$/, "") ||
          (f.required
            ? "<<< REQUIRED — provide this text >>>"
            : "<<< optional — leave blank or fill >>>"),
        "```",
        "",
      );
    }
  }
  return L.join("\n");
}

// Pure: classify every image slot present-correct / present-wrong-size / missing, carrying source paths to copy.
export function imageSlotPlan(spec, flow, present) {
  const slots = [];
  for (const a of flowAssets(spec, flow)) {
    if (a.inBinary) {
      slots.push({
        key: a.key,
        label: a.label ?? a.key,
        folder: null,
        inBinary: true,
        required: !!a.required,
        requirement: assetRequirement(a),
        status: "in-binary",
        files: [],
        problems: [],
      });
      continue;
    }
    const files = present.assets?.[a.key] ?? [];
    const res = checkAsset(a, files);
    let status;
    if (files.length === 0) status = a.required ? "missing" : "absent-optional";
    else status = res.ok ? "present-correct" : "present-wrong-size";
    slots.push({
      key: a.key,
      label: a.label ?? a.key,
      folder: `images/${a.key}`,
      inBinary: false,
      required: !!a.required,
      requirement: assetRequirement(a),
      status,
      problems: res.problems,
      files: files.map((f) => ({
        name: f.name,
        path: f.path,
        width: f.width,
        height: f.height,
        alpha: f.alpha,
      })),
    });
  }
  return slots;
}

// Pure: IMAGES-README.md — what each slot needs + its present/missing/wrong verdict. Apple carries the
// device-screenshot mandate prominently (real device/Simulator renders at the exact resolution).
export function imagesReadme(spec, flow, slots) {
  const L = [
    `# IMAGES — ${spec.displayName} (${flow})`,
    "",
    "Each slot below is a labeled subfolder. Drop the required image(s) into it, then re-run `bundle`",
    "to re-validate. Status legend: [V] present-correct · [X] present-wrong-size · missing · optional.",
    "",
  ];
  if (spec.store === "apple") {
    L.push(
      "## [!] Apple requires GENUINE device screenshots",
      "",
      "Screenshots MUST be real screenshots from an iOS **device or the iOS Simulator running this game** —",
      "sRGB, no alpha, the EXACT device resolution, and no added marketing frames in the primary slots.",
      "Apple rejects non-representative imagery. Practical capture path for a game engine:",
      "",
      "- Run the game in the iOS Simulator at the target device (e.g. iPhone 15 Pro Max) and capture the frame, OR",
      "- Render the game at the exact device resolution below and export the PNG.",
      "",
      "Do NOT use fastlane `snapshot`/`screengrab` — they are XCUITest-driven UI-test capture and do not fit an",
      "engine-rendered game. Provide the frames directly; `deliver`/the console only UPLOADS them.",
      "",
    );
  } else {
    L.push(
      "Screenshots must depict REAL app content (both stores reject non-representative marketing imagery).",
      "",
    );
  }
  for (const s of slots) {
    if (s.inBinary) {
      L.push(`## ${s.label} — SHIPS IN THE BINARY`, `- ${s.requirement}`, "");
      continue;
    }
    const head =
      s.status === "present-correct"
        ? "[V] present-correct"
        : s.status === "present-wrong-size"
          ? "[X] present-wrong-size"
          : s.status === "missing"
            ? "MISSING (required)"
            : "optional (not provided)";
    L.push(
      `## ${s.label}  —  ${head}`,
      `- folder: \`${s.folder}/\``,
      `- requires: ${s.requirement}`,
    );
    if (s.files.length)
      L.push(
        `- provided: ${s.files.map((f) => `${f.name} (${f.width ?? "?"}x${f.height ?? "?"})`).join(", ")}`,
      );
    if (s.problems.length) L.push(`- [X] problems: ${s.problems.join("; ")}`);
    L.push("");
  }
  return L.join("\n");
}

// Pure: CHECKLIST.md — the per-flow manual-upload order, reusing the evaluateChecklist verdict + console
// reminders. `verification` (release-verify verdict, Play only) leads with a loud VERIFIED / NOT VERIFIED
// banner + the artifact hash + device-screenshot path.
export function checklistMarkdown(spec, flow, evalResult, verification = null) {
  const byKey = Object.fromEntries(evalResult.items.map((i) => [i.key, i]));
  const L = [
    `# UPLOAD CHECKLIST — ${spec.displayName} (${flow})`,
    "",
    `Manual upload via the console. Overall: ${evalResult.summary.ready ? "[V] listing/images READY" : "[X] BLOCKED — " + evalResult.summary.blocked.join(", ")}.`,
    "",
    ...verificationBanner(spec, verification),
    "## 1. Binary",
    `- [ ] Upload the binary from \`binary/\` (${spec.artifact}).`,
    "",
    "## 2. Listing text (paste from COPY-PASTE.md, per locale)",
  ];
  for (const f of flowFields(spec, flow)) {
    const it = byKey[f.key];
    const m = MARK[it?.status] ?? "[ ]";
    L.push(
      `- ${m} ${fieldLabel(f)}${f.maxChars ? ` (<=${f.maxChars})` : ""} — ${it?.detail ?? ""}`,
    );
  }
  const claims = byKey.storeClaims;
  if (claims) {
    L.push(`- ${MARK[claims.status] ?? "[ ]"} Listing claims trace to the GDD — ${claims.detail}`);
    for (const u of claims.unmatched ?? []) L.push(`  - ${u.fix}`);
  }
  L.push("", "## 3. Images (upload each slot from images/, see IMAGES-README.md)");
  for (const a of flowAssets(spec, flow)) {
    const it = byKey[a.key];
    const m = it?.status === "manual" ? "[ ]" : (MARK[it?.status] ?? "[ ]");
    L.push(`- ${m} ${a.label ?? a.key} — ${it?.detail ?? ""}`);
  }
  const prov = byKey.shotProvenance;
  if (prov) {
    L.push(
      `- ${prov.status === "ok" ? "[V]" : "[!]"} Gameplay screenshots are honest captures — ${prov.detail}`,
    );
    for (const p of prov.problems ?? [])
      L.push(`  - ${p.file}: ${p.problem} (override: ${p.override})`);
  }
  const cons = flowConsole(spec, flow);
  if (cons.length) {
    L.push(
      "",
      "## 4. Console-only steps (no upload — set these IN the console; reminders, not blockers)",
    );
    for (const c of cons) L.push(`- [ ] ${c.label}${c.note ? ` — ${c.note}` : ""}`);
  }
  L.push(
    "",
    "## 5. Submit",
    `- [ ] Review everything, then Submit / Send for review in the console.`,
    spec.store === "apple"
      ? "- Note: Apple human App Review gates publish on EVERY submission (incl. updates)."
      : "- Note: Play updates default to a staged rollout (userFraction 0.1 → 1.0 on a clean window).",
    "",
  );
  return L.join("\n");
}

// Pure: the machine-readable bundle-report.json shape. `verification` (the release-verify verdict for
// the bundled binary, Play only) gates readyToUpload and is stamped in for the record.
export function bundleReport({
  spec,
  flow,
  listing,
  slots,
  evalResult,
  artifactPresent,
  artifactName,
  verification = null,
}) {
  const fields = flowFields(spec, flow).map((f) => {
    const perLoc = Object.entries(listing.byLocale[f.key] ?? {}).map(([locale, v]) => ({
      locale,
      chars: v.chars,
      maxChars: f.maxChars ?? null,
      over: !!v.over,
    }));
    const it = evalResult.items.find((i) => i.key === f.key);
    return {
      key: f.key,
      label: fieldLabel(f),
      required: !!f.required,
      maxChars: f.maxChars ?? null,
      status: it?.status ?? "missing",
      locales: perLoc,
    };
  });
  const images = slots.map((s) => ({
    key: s.key,
    status: s.status,
    required: s.required,
    count: s.files?.length ?? 0,
    requirement: s.requirement,
    problems: s.problems ?? [],
  }));
  const consoleSteps = flowConsole(spec, flow).map((c) => ({
    key: c.key,
    label: c.label,
    note: c.note ?? "",
  }));
  // Play Android carries the fail-closed release-verify gate. Other stores gate on the placeholder
  // verdict WHEN one was computed (a binary was in scope): a non-null failing verification must never
  // leave readyToUpload true just because the store is not Play.
  const verified = !!verification?.ok;
  const verifyRequired = spec.store === "play" || verification != null;
  return {
    store: spec.store,
    flow,
    artifact: {
      present: !!artifactPresent,
      name: artifactName ?? null,
      expected: spec.artifact,
      sha256: verification?.artifactHash ?? null,
    },
    fields,
    images,
    consoleStepsRemaining: consoleSteps,
    ready: evalResult.summary.ready,
    blocked: evalResult.summary.blocked,
    verification: {
      required: verifyRequired,
      verified,
      reason:
        verification?.reason ??
        (verifyRequired ? "NOT VERIFIED — no release-verify evidence recorded" : "n/a"),
      artifactHash: verification?.artifactHash ?? null,
      screenshotPath: verification?.screenshotPath ?? null,
    },
    // readyToUpload now incorporates the verification verdict, not just artifact presence: a Play
    // upload is ready ONLY with a passing release-verify record for the bundled binary.
    readyToUpload:
      evalResult.summary.ready && !!artifactPresent && (verifyRequired ? verified : true),
  };
}

// Pure: the binary plan — copy the artifact, or a graceful BINARY-TODO.txt naming what to build + how.
export function binaryPlan(store, artifact) {
  if (artifact)
    return { present: true, sourcePath: artifact, targetName: path.basename(artifact), todo: null };
  const todo =
    store === "play"
      ? [
          "# BINARY MISSING — Google Play",
          "",
          "Expected: a signed .aab (preferred) or .apk in this folder.",
          "",
          "Build it headless (Godot/Android):",
          "  node .playdreams/scripts/export-android.mjs --project <game>",
          "",
          "Then re-run `bundle` with --artifact <path-to.aab> to copy it in.",
          "",
        ].join("\n")
      : [
          "# BINARY MISSING — Apple App Store",
          "",
          "Expected: a signed .ipa in this folder.",
          "",
          "Building/signing an .ipa requires macOS + Xcode (a hard external constraint — no tool removes it).",
          "Export the Xcode project from the engine, archive + sign on a Mac, then re-run `bundle`",
          "with --artifact <path-to.ipa> to copy it in. (.ipa UPLOAD can run off-Mac; creation cannot.)",
          "",
        ].join("\n");
  return { present: false, sourcePath: null, targetName: null, todo };
}

// Pure: compose the full bundle plan store-deploy.mjs writes to disk. present = gatherPresent's shape.
// `verification` = the release-verify verdict for the bundled binary (Play only) — it drives the
// runtime-launch checklist item, readyToUpload, and the CHECKLIST.md banner.
export function buildBundlePlan({
  spec,
  flow,
  present,
  artifact = null,
  verification = null,
  extraItems = [],
}) {
  const runtimeLaunch = runtimeLaunchStatus(spec, verification);
  const evalResult = evaluateChecklist({ spec, flow, present, runtimeLaunch, extraItems });
  const listingFiles = listingPlan(spec, flow, present);
  const byLocale = {};
  for (const f of flowFields(spec, flow)) {
    const locs = present.fields?.[f.key]?.locales ?? {};
    byLocale[f.key] = {};
    for (const [loc, v] of Object.entries(locs)) {
      const chk = checkTextField(v.text ?? "", f.maxChars);
      byLocale[f.key][loc] = { chars: chk.chars, over: chk.over };
    }
  }
  const slots = imageSlotPlan(spec, flow, present);
  const binary = binaryPlan(spec.store, artifact);
  const report = bundleReport({
    spec,
    flow,
    listing: { byLocale },
    slots,
    evalResult,
    artifactPresent: binary.present,
    artifactName: binary.targetName,
    verification,
  });
  return {
    store: spec.store,
    flow,
    binary,
    listingFiles,
    copyPaste: copyPasteMarkdown(spec, flow, present),
    slots,
    imagesReadme: imagesReadme(spec, flow, slots),
    checklist: checklistMarkdown(spec, flow, evalResult, verification),
    report,
  };
}
