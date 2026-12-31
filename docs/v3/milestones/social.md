# V3 social systems

The public functions and types are exported from [core/social](../../../packages/core/src/social/index.ts). Social state belongs to one run. Use `createSocialRuntime`, `stepSocialRuntime`, `serializeSocialRuntime`, and `restoreSocialRuntime` for the simulation lifecycle. Older snapshots without reliability, interaction memory, exchange, or negotiations initialize those sections on restore. Presentation data is not part of the snapshot.

## Directional relationships

`getSocialRelationshipProfile(runtime, observer, counterpart)` returns a detached view of trust, familiarity, respect, rivalry, observed reliability, and willingness to cooperate. Reversing the IDs reads a different edge. Recording an event for one observer never implies the other person witnessed it. Joint transitions such as accepting an arrangement explicitly record both perspectives.

Reliability uses positive and negative evidence with a configurable prior, decay and per-update weight limit. Information, assistance, commitments and negotiation have separate scores as well as an overall score. Existing social action scoring and proposal evaluation use the observer’s reliability; the default prior of 0.5 adds no bias. Cooperation restrictions still apply.

## Messages and arrangements

- `sendSocialMessage` applies range, timing and cooldown checks. Both immediate and delayed **delivery** use the same handler. A delivered request or offer opens a bounded negotiation linked by `sourceMessageId` if capacity permits. An acknowledgment in transit is not a decision received by its addressee. A delivered acceptance or refusal resolves the original round only; it cannot silently accept a counteroffer.
- Use `getOutstandingNegotiations` or `openNegotiation` for direct arrangements. Pass the runtime as the transition hooks (or `{ hooks: runtime }` for response functions) to record relationship, reliability and memory effects. `evaluateNegotiation` compares a responder’s own costs and social context with independent play. It does not commit a decision.
- `acceptNegotiation`, `declineNegotiation`, `renegotiateNegotiation` and `cancelNegotiation` enforce turn ownership and deadlines. A counteroffer changes the responder. `recordAssistanceOutcome` is one-shot: the helper is the original offerer or the original request’s addressee, even after a counteroffer.
- Accepted alliance terms assign complementary roles deterministically using explicit assignments, capability profiles, trust and reliability. `renegotiateActiveAlliance` leaves the current agreement intact until acceptance. `recordRoleOutcome` requires another member as observer. `dissolveManagedAlliance` releases active roles and cancels pending revisions. Natural expiry does not count as betrayal. Reaching the alliance cap cannot silently evict a live agreement.
- Managed arrangements use `ally:neg:` IDs and do not impersonate the existing synchronized-position coordination records. A negotiated role is not evidence that a physical switch was activated.

## Evidence and learning

Delivery records the source, recipient, direct sender, bounded relay chain, observation and receipt ticks, confidence, and reliability **at receipt**, even when no belief store is supplied. Relays must match a claim received by the forwarding agent. The chain travels with the message so it survives eviction of the parent during transit. A useful report can improve rapport without proving the report true. Another report or an old belief cannot establish a contradiction. A conflicting, same-tick direct sight can resolve a claim on delivery.

Use one of the following paths for fresh observations:

- `learnFromSocialPerception(runtime, learner, frame, tick)` checks run and observer identity, selects the learner’s unexpired reports, and verifies only matching direct sightings actually present in the sensor frame. It passes the measured sight confidence to learning. There is no authoritative world lookup or inference from absence.
- For explicit control, call `verifySocialInformation(runtime, observerId, { ...observation, observerId }, tick)` with the observer ID from the owning sensor frame. Pass the returned outcomes and relevant claims or interactions to `syncAvailableSocialEvidenceToLearning`. Use `recordNegotiationOutcomeInLearning` for a participant’s resolved arrangements. The bridge uses the existing `ingestObservedEvidence` and `recordLearningEpisode` interfaces. Repeated evidence is deduplicated within bounded retention, and reports do not award self-practice.

## Speech and presentation

`formatGroundedSpeech` and `emitGroundedDialogue` produce deterministic offline text and wire-compatible speech kinds and tones from typed events. Normal clue messages distinguish direct observations from relays. `paraphraseGroundedDialogue` requires an enabled adapter and a matching runtime history entry. The adapter receives only display fields. Its response must be a plain data object with just `text`; settings, decisions, secrets, fabricated facts and wording outside `groundedParaphrases(event)` are rejected. Failures return the original template. Store accepted views only in `createPresentationCache`, never in message history, learning inputs or replay state.

## Default bounds

| State | Limit |
| --- | --- |
| Relationships and reliability | 90 directed edges each, 32 history entries per edge |
| Interactions | 24 per ordered pair, 64 per observer, 256 total, 1,800 ticks |
| Information | 48 claims per recipient, 256 total, 2 relay hops, 240 ticks for verification |
| Negotiation | 2 open per unordered pair, 32 open globally, 64 retained records, 4 rounds |
| Managed alliances | 32 retained, 180 ticks by default, 1,800 ticks maximum per term |
| Presentation cache | 256 views by default |

Interaction eviction uses FIFO or salience and recency with deterministic tie breaking. The runtime prunes by age on ordinary ticks. Negotiation configuration requires the per-pair cap to fit the global cap and the global cap to fit retained history.

## Checks

Run the native suite separately from Vitest:

```sh
node --experimental-strip-types --test --test-isolation=none tests/v3/social/native.spec.mjs
pnpm exec vitest run tests/v3/social/social.test.ts packages/core/src/social packages/core/src/simulation/subsystems.test.ts tests/v3/scoring/scoring.test.ts apps/web/src/ai/workflow.test.ts
```
