# Optional creation and dialogue providers

External generation starts disabled. The web integration exports two React panels from `apps/web/src/ai/index.ts`. The host editor and social feed must mount them to expose these controls. The modules do not register global listeners, start network calls on import, or change simulation behavior.

## Creation

Mount `AiAssistantPanel` with an `onApply` callback. The callback receives a validated bundle only after the user confirms the current preview. Use `applied.bundle` for editing or launching a run. The applied record contains a payload checksum and transport kind. The prompt, proxy URL and opaque credential reference stay out of that record. Keep pending reviews in memory.

The local button always works without provider settings. It uses seeded trait templates and the content package's seeded course generator and fallback. The description is used for external requests only. For a custom UI, create one `createGenerationWorkflow()` per editor.

1. Call `requestGeneration` with the task, prompt and input. For external creation, pass a validated config and an adapter from `resolveConfiguredAdapter`.
2. Show `pendingConsent.destination` and the full `pendingConsent.preview`. Explain the retry limit. Pass the displayed review to `confirmConsent(pendingConsent)` only on explicit approval, or call `denyConsent()` on refusal. The review expires after two minutes by default. New requests supersede earlier ones.
3. Show the complete `preview.validation.value` when validation succeeds. Label local fallbacks using `preview.source` and `preview.fallbackReason`. Only `confirmApply(preview.previewId)` accepts the reviewed bundle. Use `rejectPreview()` to discard it or `cancel()` to abort a request.
4. For additions to an existing trait catalog, pass `validationOptions.traitMode = 'addon'` and the current base traits. The panel and workflow both accept `validationOptions.budgetMode`. Equal intensity budgets apply to trait and scenario lineups, including offline templates.

The browser applies the hand-authored trait and character schemas, `createTraitCatalog` and `validateCharacterLineup`. Maps pass `loadObstacleMap` and `validateMapDefinitionData`. Scenarios are assembled with the selected seed, characters, traits and trusted actions, then checked by `loadConfiguration` and `validateConfigurationData`. Connectivity checks remain enabled. Invalid external content falls back to a separately validated local preview.

## Provider contract

The package entry point is `packages/ai-providers/src/index.ts`. A `ProviderAdapter` has an ID, a fixed destination and a `send(request, signal)` method returning JSON text. The built-in adapters send only to the configured proxy or desktop bridge. Provider-specific request formatting belongs on the trusted host. Never install a provider SDK with a browser credential.

| Task | Accepted input fields | Required JSON response |
| --- | --- | --- |
| `traits` | Optional unsigned 32-bit seed and participantCount from 2 to 10 | `{ traits, characters }` with unique IDs and resolved trait assignments |
| `scenario` | Same as traits | `{ scenario }` with optional `traits` and `characters` |
| `map` | Same as traits | `{ map }` containing a complete V1 obstacle map |
| `dialogue-paraphrase` | `messageId`, `text`, optional `tone` and `speechKind` | Exactly `{ text }` with 1 to 240 characters |

The proxy and client check the response fields and requested participant count. This count must match the trait lineup, scenario starts or map default count. The structural parsers in `content.ts` and `predicates.ts` define the nested fields and allowed rule operations. Responses must contain one JSON document. Markdown wrappers, additional fields, executable rules and unsupported operations fail validation. The web acceptance layer performs the full catalog and semantic checks before applying content.

The content payload has a 32 KiB UTF-8 limit and a 12,000-character prompt limit. Output is capped at 48 KiB. JSON limits include 24 nesting levels, 4,000 values, 48 properties per object and 128 entries per array. Rules allow 16 KiB, 8 levels, 64 nodes, 8 children per group and 16 object references.

Each attempt has an 8-second default deadline, clamped to 100 ms through 20 seconds. The default is one retry, with a maximum of two retries for transient errors. Cancellation aborts active requests and retry delays without generating a fallback. Receipts bind one task, destination, canonical content checksum, size and expiration. The review uses a detached copy. Checksums detect accidental changes and provide no authentication. Protect shared proxies with independent access controls.

## Credentials and sharing

Set an explicit HTTPS proxy endpoint or a loopback HTTP endpoint, or select a desktop bridge with a secret store. The [proxy setup guide](../services/ai-proxy/README.md) describes upstream selection and origin restrictions. The desktop host must expose `__TRAITVERSE_DESKTOP_AI__` with `hasSecretStore` enabled and implement `invoke('ai.generate', args, signal)`. The host resolves an opaque reference internally, enforces the deadline, cancels upstream work when signaled and returns only bounded artifact JSON.

Persist only settings accepted by `saveBrowserAiSettings`. Secret references stay in memory. Do not put credentials in provider names, model IDs, URL paths or prompts. Pattern checks are a secondary guard and cannot identify arbitrary opaque values. Use `buildSecretFreeShareUrl` and `exportSecretFreeConfiguration` on configuration data.

## Replays

Use `recordAppliedReplay(applied, { throughTick, runId }, configuration)` for a deterministic recording or `attachAppliedProvenanceToReplay(replay, applied, configuration)` for an existing capture. A confirmed scenario supplies its complete configuration automatically to the recorder. For traits and maps, supply the final playable configuration containing the confirmed content. Map checks compare ID, name, dimensions, objects and the occupied spawn slots in catalog order. Character selection and the tick limit can be customized when assembling the run.

The V1 replay stores the actual simulation input in `initialConfig`. Playback does not regenerate content. Save the returned `sidecar` alongside the replay if provenance or map-specific editor metadata such as routes and reserve slots is needed. The sidecar is limited to 64 records and 64 KiB. It contains checksums, transport kind, provider and model IDs, and the validated map when applicable. It omits prompts, endpoint URLs, receipts, secret references and dialogue overrides. Verify it with `verifyReplayProvenance` before use.

## Dialogue

Pass a real event, its social runtime as `source`, the configured adapter and a per-run `createWebDialoguePresentationStore()` to `DialogueParaphrasePanel`. Render `resolveDialogueDisplayText(event, store)` in the feed and refresh on `onDisplayChange`. The panel sends only reviewed wording and message metadata, with no retries.

For a custom view, show the review from `prepareDialogueParaphrase`, obtain a receipt via `approve()` on user action, and pass it to `requestDialogueParaphrase`. Show the original and suggested text before calling the result's `confirm(store)`. The bridge checks the run, recorded dialogue, indexed social message, sender and recipient. Expired history, invented lines and mismatched events cannot acquire overrides. The presentation store never writes to authoritative events or commands. Local fallback keeps the original wording.

## Verification

Run `node --test services/ai-proxy/test/*.test.mjs` for the proxy. The handler suite can also run alone without a listening socket. With workspace dependencies present, run `pnpm exec vitest run apps/web/src/ai`, `pnpm typecheck` and `pnpm build`.
