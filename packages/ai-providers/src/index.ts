export {
  AI_LIMITS, RESERVED_KEYS, canonicalJson, clampInt, deepFreeze, fingerprint, fnv1aHex,
  inspectJsonBoundary, isPlainRecord, issue, ok, fail, parseBoundedJson, utf8Bytes,
} from './limits'
export type { AiLimitProfile, ValidationIssue, ValidationResult } from './limits'
export {
  DIMENSIONS, DIMENSION_SET, STATS, STAT_SET, parseEffect, parsePredicate, parsePredicateRoot, visitPredicate,
} from './predicates'
export type { Dimension, Effect, Predicate, RuleContext, Stat } from './predicates'
export {
  CONTENT_ID, COLOR, OBJECT_KINDS, parseCharacterTemplate, parseMapDefinition, parseScenario,
  parseTraitDefinition, parseWorldObject, validateActionDefinition, validateDialogueParaphraseArtifact,
  validateMapArtifact, validateScenarioArtifact, validateTraitsArtifact,
} from './content'
export type {
  ActionDefinition, CharacterTemplate, CharacterTraitAssignment, DialogueParaphraseArtifact,
  MapArtifact, MapDefinition, Objective, Point, RouteDefinition, Scenario, ScenarioArtifact,
  SpawnSlot, TraitDefinition, TraitModifier, TraitsArtifact, WorldObject, ObjectKind,
} from './content'
export {
  DEFAULT_BROWSER_AI_CONFIG, SECRET_PATTERNS, assertNoSecrets, detectSecrets, isLoopbackHost,
  parseHttpUrl, redactSecrets, sanitizeForPersistence, validateBrowserAiConfig, validateProxyEndpoint,
  validateSecretRef,
} from './secrets'
export type { BrowserAiConfig, ParsedUrl } from './secrets'
export {
  DEFAULT_CONSENT_TTL_MS, DESKTOP_SECRET_STORE_DESTINATION, GENERATION_TASKS, MAX_CONSENT_TTL_MS,
  computePayloadFingerprint, createConsentGate, createConsentPromptData, createConsentReceipt,
  validateConsentDestination, verifyConsent,
} from './consent'
export type { ConsentDecision, ConsentExpectation, ConsentGate, ConsentPromptData, ConsentReceipt, ConsentScope, GenerationTask } from './consent'
export {
  ProviderError, assertConsented, createDesktopSecretStoreAdapter, createProxyAdapter,
  linkAbortSignal, normalizeRetries, normalizeTimeout, transmittedPayload, validateRequestPrompt,
} from './transport'
export type {
  DesktopAdapterOptions, DesktopInvokeLike, FetchLike, ProviderAdapter, ProviderErrorCode,
  ProviderRequest, ProxyAdapterOptions,
} from './transport'
export {
  createLocalMapArtifact, createLocalScenarioArtifact, createLocalTemplateProvider,
  createLocalTraitsArtifact, createSeededRng, localArtifactForTask,
} from './localTemplates'
export type { LocalTemplateOptions } from './localTemplates'
export {
  assertPresentationOnly, buildDialogueParaphraseInput, buildDialogueParaphrasePrompt,
  createDialoguePresentation, createDialoguePresentationStore, isRealMessageDialogue,
} from './dialogue'
export type {
  AuthoritativeDialogueRef, DialogueParaphraseInput, DialoguePresentation, DialoguePresentationStore,
  DialogueProvenanceRef,
} from './dialogue'
export {
  MAX_CONFIG_BYTES, MAX_PROVENANCE_RECORDS, MAX_PROVENANCE_SIDECAR_BYTES, REPLAY_PROVENANCE_VERSION,
  attachReplayProvenance, createExternalGenerationProvenance, extractReplayGenerationInput, matchesReplayMap,
  verifyReplayProvenance,
} from './replay'
export type { ExternalGenerationProvenance, ReplayLike, ReplayProvenanceSidecar } from './replay'
export {
  buildGenerationPayload, generateMap, generateScenario, generateTraits, paraphraseDialogueText,
  resolveProviderId, runGeneration, validateGenerationPayload,
} from './pipeline'
export type { GeneratedArtifact, GenerationFailure, GenerationOptions, GenerationResult, GenerationSuccess, TaskOptions } from './pipeline'
