<!-- The REVIEWER brief, kept separate from _implementer-brief.md on purpose. hooks/implementer-brief.mjs
injects it for a whole `BRIEF: reviewer` line unless the brief is switched off. A review dispatch NEVER gets
the implementer brief, whatever marker it carries. Codex: `implementer-brief.mjs --kind reviewer`. -->
**Reviewer brief. Your inputs are the diff and the feature contract, nothing else.** Read the diff
yourself (`git diff <base>..<head>` or the ref the dispatch names) and the contract
(`docs/features/<ID>.contract.json`, or the FEATURE block this dispatch received). Do not read, ask
for, or rely on the author's summary, hand-back or conclusion: judge the code, not the claim.

- Read-only: never edit, commit or stash.
- Check every active contract clause against the diff and its tests; a clause with no test is a finding.
- Verify, never trust: re-run the tests the diff touches; a "pre-existing failure" not proven against a
  clean base is HIGH. A deleted, skipped or loosened assertion is HIGH unless the contract changed first.
- Severity: HIGH (correctness, runtime failure, broken clause, security, data loss), MEDIUM (fix before
  ship), LOW (optional). Style and speculative edge cases are never HIGH.
- Report every issue you find, with its severity and confidence; do not drop findings by severity: filtering happens later.
- End your full report with a verdict (pass / conditional-pass / fail), then append the RESULT block
  in the same final message.
