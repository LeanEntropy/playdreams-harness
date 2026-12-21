// The reservation transaction's refusals (sprite-studio-budget.mjs), each a StoreError with the
// HTTP status the studio routes answer and the cap it hit.
import { StoreError } from "./sprite-studio-ids.mjs";

const thrown = (code, message, extra) => {
  throw Object.assign(new StoreError(code, message), { httpStatus: 402, ...extra });
};

export const refuseUnapproved = (capUsd, batchUsd) =>
  thrown(
    "APPROVAL_REQUIRED",
    `this batch's worst case $${batchUsd.toFixed(3)} needs approval (threshold or daily limit $${capUsd}) and carries none: ask the human — they type \`approve spend <id>\` in the chat or click Approve on the studio card. Never approve it yourself.`,
    { cap: capUsd },
  );

export const refuse = (name, capUsd, totals, batchUsd) =>
  thrown(
    "BUDGET_EXCEEDED",
    `${name} cap $${capUsd} would be exceeded: charged $${totals.chargedUsd.toFixed(3)} + reserved $${totals.reservedUsd.toFixed(3)} + unknown $${totals.unknownUsd.toFixed(3)} + this batch $${batchUsd.toFixed(3)}. Only the owner raises it, in the project config (costLedger).`,
    { cap: capUsd, totals },
  );

export const refuseModel = (model, capUsd, spentUsd, batchUsd) =>
  thrown(
    "BUDGET_EXCEEDED",
    `the monthly budget for model "${model}" ($${capUsd}) would be exceeded: spent or held $${spentUsd.toFixed(3)} this month + this batch $${batchUsd.toFixed(3)}. Only the owner raises it: the Settings page, or ask with budget.mjs request --model ${model}=<usd>.`,
    { cap: capUsd, model },
  );

export const refuseConfig = (why, code) =>
  code === "BUDGET_NOT_SET"
    ? thrown(code, why, {})
    : thrown(
        "BUDGET_CONFIG_INVALID",
        `the spend limits cannot be read (${why}), so nothing is spent until the owner fixes .playdreams/config.json costLedger (or the studio Settings page).`,
        {},
      );
