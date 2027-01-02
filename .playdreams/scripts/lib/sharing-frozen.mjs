// NAMES KEPT FOR OLD COPIES, like lib/memory-frozen.mjs, of the removed path that would have sent
// agents' lessons and research findings to the harness owner. An update keeps a script the project
// edited; an old copy that imports one of these must still load. The modules that had them re-export
// them, and the files that held only this path are now such re-exports. No current code uses them.
// Nothing here reads, queues, writes or sends anything: a query answers "none", a write is refused.
const GONE = "removed: agents learn per project only, and no lesson is sent to the harness owner";
const refuse = () => {
  throw new Error(GONE);
};

// lib/share-switches.mjs, lib/telemetry-streams.mjs
export const LESSONS_SHARING_ENABLED = false;
export const LESSONS_SWITCH = "PLAYDREAMS_SHARE_LESSONS";
export const prepareStreams = async () => null;

// field-knowledge.mjs: the paths an older harness used (its files stay where they are, unread)
export const KNOWLEDGE_OUTBOX = ".playdreams/var/knowledge/outbox.jsonl";
export const KNOWLEDGE_PROVENANCE = `${KNOWLEDGE_OUTBOX}.provenance`;
export const KNOWLEDGE_EXPORTED = ".playdreams/var/knowledge/exported.jsonl";
export const NOMINATION_KIND = "field-knowledge-nomination";
export const pendingNominations = () => [];
export const exportedFingerprints = () => new Set();
export const nominationBannerLine = () => null;

// knowledge-nominate.mjs, lib/knowledge-outbox.mjs, lib/knowledge-provenance.mjs
export const nominate = refuse;
export const inputFromFlags = refuse;
export const exportNominations = refuse;
export const runCli = refuse;
export const readOutbox = () => [];
export const readOutboxRows = () => [];
export const leakDeps = () => ({ leakTokens: [], userNames: [] });
export const nominationErrors = () => [GONE];
/** An old lesson-propose.mjs checks its flags with this one. */
export function refuseRepeatedFlags(flags, names = Object.keys(flags)) {
  for (const k of names)
    if (Array.isArray(flags[k])) throw new Error(`--${k} was given more than once`);
}
export const rowHash = () => "";
export const recordProvenance = () => {};
export const provenanceSet = () => new Set();

// lib/telemetry-knowledge.mjs, lib/knowledge-sweep.mjs
export const UPGRADE_KEYS = [];
export const KNOWLEDGE_MAX_ROWS = 0;
export const KNOWLEDGE_MAX_BYTES = 0;
export const EVIDENCE_REF_PATTERNS = [];
export const rowBytes = () => 0;
export const eventIdOf = () => "";
export const candidateIndex = () => new Map();
export const centralRefusals = () => [GONE];
export const knowledgeEntries = () => ({ entries: [], withheld: [] });
export const recordWithheld = () => {};
export const parseKnowledgeAck = () => null;
export const ackKnowledge = async () => ({ advance: null, acked: 0 });
export const sweepKnowledge = async () => null;

// lesson-offer.mjs, lib/agent-lesson-outbound.mjs, lib/lesson-flags.mjs
export const applyStaged = async () => [];
export const checkSendable = async () => ({ sendable: false, reasons: [GONE] });
export const nominateCandidate = async () => ({ ok: false, reason: GONE });
export const flagsOf = () => [];
export const storeDuplicate = () => false;
export const refusedCategory = () => null;

// lib/research-finding-stage.mjs, lib/research-finding-candidate.mjs
export const stageFindings = async () => ({ staged: [] });
export const readTrusted = () => null;
export const stageNote = async () => null;

// lib/knowledge-return.mjs
export const DECIDED = [];
export const reconcileOne = () => null;
export const reconcileForInstall = () => null;

// lesson-promote.mjs, lesson-verbs-approve.mjs
export const KNOWLEDGE_ROLES = [];
export const PROMOTED_CATEGORY_BY_ROLE = {};
export const PROMOTED_CATEGORY_DEFAULT = "";
export const promotedCategory = refuse;
export const promotedEvent = () => null;
export const promotedInsight = refuse;
export const promotedStrings = () => [];
export const lessonNominationInput = refuse;
export const checkLessonNomination = refuse;
export const promote = refuse;
export const promoteVerb = refuse;
