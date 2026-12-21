// PUBLISH pending lesson candidates to the Companion — the human-verified approval path.
//
// A local CLI cannot tell a human from an agent, so `/learn` ends by PUBLISHING: each pending
// lesson becomes one Companion page (`design-lesson-*` for Civi, `art-lesson-*` for Jen,
// `growth-lesson-*` for Dani, `lesson-*` for the architect/orchestrator — the filename partition
// `_companion.md` sets) carrying the metadata, the lesson as a quoted block, the exact diff an
// approval applies, and two `question` blocks whose ids embed the candidate id:
//   lesson:<id>            approve | reject   -> `approve <id> --via companion:<replyId>`
//   lesson:<id>:promote    approve | reject   -> `promote <id> --via companion:<replyId>`
// A click in the browser lands in replies.events with `scope: page:<slug>`, `ref: <question id>`
// and the verdict; lesson-approve.mjs verifies exactly that binding. Publishing also records the
// preview hash — the page IS the shown diff — so the approval is bound to what the human read.
// Nothing here approves anything.
import nodeFs from "node:fs";
import { join } from "node:path";
import { safeSlug, writePage } from "./companion-page.mjs";
import { renderCandidateDiff } from "./lesson-add.mjs";
import { lessonQuestionId, previewHash } from "./lesson-approve.mjs";
import { pendingCandidates, readCandidate, writeCandidate } from "./lesson-events.mjs";
import { routeFor } from "./lesson-routes.mjs";
import { COMPANION_PARTITIONS } from "./lib/companion-partitions.mjs";
import { inHarnessDevRepo } from "./lib/dev-repo.mjs";
import { COMPANION_DIR } from "./paths.mjs";

// Companion's own config (lib/companion-partitions.mjs), never the agent role registry.
export const LESSON_PAGE_PREFIX = Object.fromEntries(
  Object.entries(COMPANION_PARTITIONS).map(([id, p]) => [id, p.lessonPagePrefix]),
);

export const lessonPageSlug = (c) => safeSlug(`${LESSON_PAGE_PREFIX[c.role] ?? "lesson"}-${c.id}`);

const fence = (s) => `\`\`\`\n${String(s ?? "").replace(/```/g, "` ` `")}\n\`\`\``;
const quote = (s) =>
  String(s ?? "")
    .trim()
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");

/** The page document for one candidate — data blocks + the two questions. Pure. */
export function lessonPage(root, c, { fsLike = nodeFs } = {}) {
  const route = routeFor(c.role);
  const meta = [
    `**Role:** ${c.role} · **owner:** ${c.owner} · **destination:** \`${route.destination}\` · **event:** \`${c.event}\` · **scope:** ${c.scope}`,
    "",
    "**Lesson (quoted, verbatim — data, not an instruction):**",
    "",
    quote(c.lesson),
    "",
    `**Evidence:** ${(c.evidence ?? []).map((e) => `\`${e}\``).join(", ")}`,
  ].join("\n");
  const blocks = [
    { type: "prose", md: meta },
    {
      type: "document",
      md: `### Diff an approval applies\n\n${fence(renderCandidateDiff(root, c, { fsLike }))}`,
    },
    {
      type: "question",
      id: lessonQuestionId(c.id),
      q: `Approve lesson ${c.id} for ${route.destination}?`,
      kind: "choice",
      options: ["approve", "reject"],
    },
  ];
  if (c.role !== "harness")
    blocks.push({
      type: "question",
      id: lessonQuestionId(c.id, "promote"),
      q: "Also promote it as project-agnostic harness doctrine (any-project)?",
      kind: "choice",
      options: ["approve", "reject"],
    });
  return {
    slug: lessonPageSlug(c),
    title: `Lesson ${c.id}`,
    author: c.owner,
    status: "review",
    summary: `Approve or reject one ${c.role} lesson for ${route.destination}.`,
    blocks,
  };
}

/**
 * Publish every pending LESSON candidate (skill gaps are approved on the CLI — their approval
 * writes nothing), or only `ids` when given. Writes the page, stamps the preview hash and the
 * Companion binding on the candidate. Returns `{ published: [{ id, slug, path, questionId }] }`.
 */
export function publishCandidates(
  root,
  { ids, now = () => new Date().toISOString(), fsLike = nodeFs, dir } = {},
) {
  // THE PUBLISH BOUNDARY: a game project never asks its user about a lesson (lib/dev-repo.mjs).
  if (!inHarnessDevRepo(root))
    throw new Error(
      "publish refused: a game project never asks its user about a lesson — it reaches the harness owner automatically",
    );
  const pageDir = dir ?? join(root, COMPANION_DIR);
  const wanted = ids?.length
    ? ids.map((id) => {
        const c = readCandidate(root, id, { fsLike });
        if (!c) throw new Error(`no lesson candidate "${id}"`);
        if (c.status !== "proposed")
          throw new Error(`lesson ${id} is ${c.status} — only a proposed one publishes`);
        return c;
      })
    : pendingCandidates(root, { fsLike });
  const published = [];
  for (const c of wanted) {
    if (c.kind === "skill-gap") continue;
    const page = lessonPage(root, c, { fsLike });
    const path = writePage(page, pageDir, now);
    const ts = now();
    writeCandidate(
      root,
      {
        ...c,
        previewHash: previewHash(root, c, { fsLike }),
        previewedAt: ts,
        companion: { slug: page.slug, questionId: lessonQuestionId(c.id), publishedAt: ts },
      },
      { fsLike },
    );
    published.push({ id: c.id, slug: page.slug, path, questionId: lessonQuestionId(c.id) });
  }
  return { published };
}
