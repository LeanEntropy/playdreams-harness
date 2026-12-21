// playtest-synthesis core — pure: exported playtest evidence in, a prioritized fix list out.
// No I/O and no imports (the CLI, playtest-synthesis.mjs, reads the files). Nothing here imports
// Companion code: the reply/session shapes are re-read from their on-disk format (_companion.md).
//
// METHOD (BMAD gametest `gds-playtest-plan` § Post-Playtest Analysis + knowledge/playtesting.md):
//   Raw feedback -> Categorize -> Pattern match -> Severity -> Prioritize -> Action.
//   Categories: bug, usability, balance, feel, content, polish.
//   Severity:   critical = blocks progression; major = significantly impacts the experience;
//               minor = noticeable but manageable.
//   Patterns:   1 mention -> note; 3+ -> investigate; 50%+ of responses -> priority issue.
//   Priority:   P0 critical; P1 major, or a minor at priority frequency; P2 minor at investigate
//               frequency; P3 a single note.
//   Facts (numbers, tool output) are kept apart from opinions; both are listed, facts drive fixes.
// The five play signals of _companion.md "Round discipline" tag each reply.

export const CATEGORIES = Object.freeze({
  bug: /\bcrash|\bfreez|\bglitch|\bbug\b|broken|soft-?lock|stuck|error|doesn'?t work|not working|froze/i,
  usability:
    /confus|unclear|didn'?t (know|understand|get)|where (do|is)|what (do|am) i|hard to (see|read|find)|tutorial|button|menu|\bui\b|\bhud\b/i,
  balance:
    /too (hard|easy|slow|fast|many|few)|unfair|difficult|grind|impossible|trivial|cheap death/i,
  feel: /control|jump|input|lag|respons|floaty|sluggish|pacing|clunky|feel/i,
  content: /more (levels|content|variety)|repetitive|bor(ing|ed)|nothing to do|short|wish there/i,
  polish: /sound|audio|music|visual|animation|juice|effect|art|ugly|colou?r|font/i,
});

export const SIGNALS = Object.freeze({
  confusion: /confus|unclear|didn'?t (know|understand|get)|lost|what (do|am) i|no idea/i,
  frustration: /frustrat|annoy|keep (dying|failing|losing)|unfair|tried \d+|again and again|rage/i,
  engagement: /one more|\bfun\b|loved?|addict|hooked|great|enjoy/i,
  boredom: /bor(ing|ed)|repetitive|tedious|dragg|lost interest|quit/i,
  discovery: /\boh!|discover|surpris|didn'?t expect|clever|aha/i,
});

const BLOCKING =
  /crash|freez|froze|soft-?lock|stuck|can'?t (continue|progress|start|move)|won'?t (load|start)|black screen/i;
const NEGATIVE_PICK = /^(no|never|kill|pivot|worse|neither|nope)\b/i;
const FACT = /\b\d+(\.\d+)?\b|\btimes\b|\bdied\b|\bquit\b|\bafter\b/i;

export const RECOMMEND = Object.freeze({
  bug: { owner: "implementer", action: "Reproduce, then fix (immediate)" },
  usability: {
    owner: "civi + jen",
    action: "Clarify the cue or onboarding; re-test with a fresh player",
  },
  balance: { owner: "civi", action: "Tune the parameter in docs/balancing.csv, then re-playtest" },
  feel: { owner: "implementer", action: "Iterate the feel parameters; A/B them next round" },
  content: { owner: "civi", action: "Design consideration — never add scope from one voice" },
  polish: { owner: "jen", action: "Polish pass on visuals, audio or juice" },
});

/** Fold reply rows like the Companion does on read: amendments collapse onto their root (latest
 * wins), a withdrawal anywhere in the chain drops it, and a no-id row stands alone. */
export function foldReplies(rows) {
  const byId = new Map(rows.filter((r) => r?.id).map((r) => [r.id, r]));
  const rootOf = (r) => {
    const seen = new Set();
    let cur = r;
    while (cur?.amends && byId.has(cur.amends) && !seen.has(cur.amends)) {
      seen.add(cur.amends);
      cur = byId.get(cur.amends);
    }
    return cur;
  };
  const chains = new Map();
  rows.forEach((r, i) => {
    if (!r || typeof r !== "object") return;
    const root = rootOf(r);
    const key = root?.id ?? `row-${i}`;
    const c = chains.get(key) ?? { latest: null, withdrawn: false };
    if (r.withdrawn === true || r.verdict === "withdrawn") c.withdrawn = true;
    else c.latest = { ...r, rootId: key };
    chains.set(key, c);
  });
  return [...chains.values()].filter((c) => !c.withdrawn && c.latest).map((c) => c.latest);
}

const NEGATIVE_SIGNALS = new Set(["confusion", "frustration", "boredom"]);
const tagsOf = (table, text) => Object.keys(table).filter((k) => table[k].test(text));

/** Raw findings from the replies of the playtest sessions given. */
export function replyFindings(sessions, replies) {
  const out = [];
  const totals = {};
  for (const s of sessions) {
    const scope = `session:${s.id}`;
    const qs = new Map((s.questions ?? []).map((q) => [q.id, q]));
    for (const r of replies.filter((x) => x.scope === scope && x.ref !== "ask")) {
      const q = qs.get(r.ref) ?? { id: r.ref ?? "general", q: r.ref ?? "general", kind: "text" };
      const key = `${s.id}/${q.id}`;
      totals[key] = (totals[key] ?? 0) + 1;
      const text = String(r.comment ?? "").trim();
      const pick = String(r.verdict ?? "").trim();
      const signals = tagsOf(SIGNALS, text);
      const base = { session: s.id, question: q.id, prompt: q.q, at: r.ts ?? null, signals };
      if (q.kind === "scale" && pick !== "") {
        const v = Number(pick);
        const max = Number(q.max) || 5;
        if (Number.isFinite(v) && v <= Math.floor(max * 0.4))
          out.push({
            ...base,
            kind: "score",
            text: `${q.q} scored ${v}/${max}`,
            fact: true,
            category: "content",
            severity: "major",
          });
        else if (Number.isFinite(v))
          out.push({ ...base, kind: "positive", text: `${q.q} scored ${v}/${max}`, fact: true });
      } else if (pick && NEGATIVE_PICK.test(pick)) {
        out.push({
          ...base,
          kind: "pick",
          text: `${q.q} -> "${pick}"${text ? `: ${text}` : ""}`,
          fact: false,
          category: tagsOf(CATEGORIES, text)[0] ?? "content",
          severity: "major",
        });
        continue;
      }
      if (!text) continue;
      const cats = tagsOf(CATEGORIES, text);
      // Praise names the thing it praises ("loved the double jump"), so a category word alone does
      // not make it a complaint: positive = an engagement/discovery signal, no negative signal.
      const positive =
        signals.some((g) => g === "engagement" || g === "discovery") &&
        !signals.some((g) => NEGATIVE_SIGNALS.has(g)) &&
        !BLOCKING.test(text);
      if (positive) {
        out.push({ ...base, kind: "positive", text, fact: FACT.test(text) });
        continue;
      }
      const category = cats[0] ?? "usability";
      const severity = BLOCKING.test(text)
        ? "critical"
        : signals.some((g) => g === "frustration" || g === "confusion") || cats.length > 1
          ? "major"
          : "minor";
      out.push({ ...base, kind: "reply", text, fact: FACT.test(text), category, severity });
    }
  }
  return { findings: out, totals };
}

const errs = (d) => [
  ...(d?.consoleErrors ?? []),
  ...(d?.pageErrors ?? []),
  ...(d?.gameErrors ?? []),
];

/** Tool-evidence findings from a feature-verify.json record (smoke, capture, Jen's art verdict,
 * and any other section that reports ok:false). Facts, by construction. */
export function verifyFindings(verify) {
  const out = [];
  if (!verify || typeof verify !== "object") return out;
  const f = (source, text, category, severity) =>
    out.push({ source, kind: "tool", text, fact: true, category, severity, signals: [] });
  const s = verify.smoke;
  if (s) {
    if (s.ok === false)
      f(
        "smoke",
        `boot smoke failed (${s.status ?? "fail"}${s.errorCount ? `, ${s.errorCount} error(s)` : ""})`,
        "bug",
        "critical",
      );
    for (const [name, d] of Object.entries(s.details ?? {})) {
      if (!d || d.skipped) continue;
      const e = errs(d);
      if (d.ok === false || e.length)
        f(
          "smoke",
          `${name}: ${e.length} runtime error(s)${e[0] ? ` — ${String(e[0]).slice(0, 120)}` : ""}`,
          "bug",
          "critical",
        );
      if (d.progressed === false)
        f(
          "smoke",
          `${name}: the game did not progress (frame ${d.frameBefore}->${d.frameAfter})`,
          "bug",
          "critical",
        );
      if (Number.isFinite(d.perf?.fps) && d.perf.fps < 30)
        f("smoke", `${name}: ${d.perf.fps} fps sampled (< 30)`, "feel", "major");
      if (d.identical === false)
        f("smoke", `${name}: same seed gave different results`, "bug", "major");
    }
    if (s.warnings?.status === "fail")
      f("smoke", "boot smoke warnings failed the allowlist", "bug", "minor");
  }
  if (verify.capture?.pixel?.ok === false)
    f(
      "capture",
      `capture looks blank (${verify.capture.pixel.reason ?? "pixel check failed"})`,
      "bug",
      "critical",
    );
  const art = verify.art;
  if (art?.verdict === "rejected")
    f(
      "art",
      `Jen rejected the ${art.scope ?? "screen"} capture of ${art.featureId ?? "the feature"}`,
      "polish",
      "major",
    );
  for (const [k, v] of Object.entries(verify)) {
    if (["smoke", "capture", "art"].includes(k) || !v || typeof v !== "object") continue;
    if (v.ok === false)
      f(k, `${k} failed${v.reason ? `: ${String(v.reason).slice(0, 120)}` : ""}`, "bug", "major");
  }
  return out;
}

const SEV_RANK = { critical: 0, major: 1, minor: 2 };

/** Pattern-match, then prioritize. Returns { fixes, positives }. */
export function prioritize(findings, totals = {}) {
  const groups = new Map();
  const positives = [];
  for (const x of findings) {
    if (x.kind === "positive") {
      positives.push(x);
      continue;
    }
    const key =
      x.kind === "tool" ? `tool:${x.source}:${x.text}` : `${x.session}/${x.question}:${x.category}`;
    const g = groups.get(key) ?? { ...x, count: 0, evidence: [], facts: 0 };
    g.count++;
    if (SEV_RANK[x.severity] < SEV_RANK[g.severity]) g.severity = x.severity;
    if (x.fact) g.facts++;
    g.evidence.push(x.text);
    g.signals = [...new Set([...(g.signals ?? []), ...(x.signals ?? [])])];
    groups.set(key, g);
  }
  const fixes = [...groups.values()].map((g) => {
    const of = g.kind === "tool" ? 1 : (totals[`${g.session}/${g.question}`] ?? g.count);
    const share = of ? g.count / of : 0;
    const pattern =
      g.kind === "tool"
        ? "measured"
        : share >= 0.5 && g.count >= 2
          ? "priority"
          : g.count >= 3
            ? "investigate"
            : "note";
    const priority =
      g.severity === "critical"
        ? "P0"
        : g.severity === "major" || pattern === "priority"
          ? "P1"
          : pattern === "investigate"
            ? "P2"
            : "P3";
    const rec = RECOMMEND[g.category] ?? RECOMMEND.bug;
    return {
      priority,
      severity: g.severity,
      category: g.category,
      area: g.kind === "tool" ? g.source : `${g.session} / ${g.question}`,
      issue: g.evidence[0],
      mentions: g.count,
      of,
      pattern,
      basis: g.facts ? (g.facts === g.count ? "fact" : "fact + opinion") : "opinion",
      signals: g.signals ?? [],
      evidence: g.evidence,
      owner: g.source === "art" ? "jen" : rec.owner,
      action: rec.action,
    };
  });
  fixes.sort(
    (a, b) =>
      a.priority.localeCompare(b.priority) ||
      b.mentions - a.mentions ||
      a.area.localeCompare(b.area),
  );
  return { fixes, positives };
}

/** The whole synthesis over already-read inputs. */
export function synthesize({ sessions = [], replies = [], verify = null } = {}) {
  const playtests = sessions.filter((s) => s?.mode === "playtest" || s?.mode === "design-question");
  const folded = foldReplies(replies);
  const { findings, totals } = replyFindings(playtests, folded);
  const all = [...verifyFindings(verify), ...findings];
  const { fixes, positives } = prioritize(all, totals);
  return {
    sessions: playtests.map((s) => s.id),
    responses: Object.values(totals).reduce((a, n) => a + n, 0),
    toolSections: verify ? Object.keys(verify).length : 0,
    fixes,
    positives,
  };
}
