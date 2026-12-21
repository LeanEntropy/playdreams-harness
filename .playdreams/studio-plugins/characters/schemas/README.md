character.json describes identity and an optional legacy pointer. rev.json describes the initial legacy snapshot only. The reader checks both schemas with a limited validator in server/schema.mjs. Extend the validator and tests before adding schema keywords. The script hash identifies the file at backfill time. It cannot prove which bytes ran historically.

lineage.json describes one immutable historical step. Each input and output has its own confidence. A candidateArtId links to a possible generated event and requires inferred confidence. Resolve parents and prompts from the registry. A matching digest alone cannot identify the producer. Grouped clips carry one tasks entry per ledger transaction. The output producer references its task ID. Costs are display copies. A documented approval records evidence only and grants no permissions.

job.json describes an offline local tint computation. Input and output hashes use lowercase SHA-256 hex. The input digest covers the JSON array [action,char,baseRev,model,mask,uvHash,outfitRev] encoded as UTF-8. The runner also checks terminal state, digest and filename consistency.

publish-request.json describes the internal request for a reviewed tint revision. Only the host can supply a confirmation decision through its owner flow. The decision ID alone grants no access. No plugin approval record is stored.

manifest.json covers uncompressed tint exports. Each character maps to one reviewed revision, immutable outfit digest, approval reference, ordered clip labels and one default GLB. The array index identifies a clip, including duplicate names. No playback policy, event markers, height, forward axis or attachment metadata is inferred. Items must be empty. The file digest is lowercase SHA-256 hex. prevHash includes the sha256: prefix or is null on first publish.

### Face labels

elements.json describes an immutable map. Concatenate one unsigned byte per triangle in topo-1 primitive order. Hash these bytes followed by the UTF-8 topoHash string including its sha256: prefix. Use the resulting lowercase hex without the prefix for elements/<hex>.json and elements/<hex>.labels.bin. Keep the prefix in record digests. elements-draft.json describes elements/draft.json. The first map has a null parent. Revisit earlier versions by restoring the existing digest.

external-import.json records the approved source and intended use, creator, licence, decision digest, fetch time, attribution and SHA-256 digests of both the received package and the inspected self-contained GLB.
