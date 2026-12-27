// Deterministic local keyword-to-trait mapper (no network, no AI, no RNG).
// Maps plain-language character concepts to the six fictional built-in traits.
import { fitTraitsToBudget } from './allocation'

export const CONCEPT_TRAIT_IDS = [
  'ego',
  'discipline',
  'talent',
  'hard-work',
  'obsession',
  'motivation',
] as const

export type ConceptTraitId = (typeof CONCEPT_TRAIT_IDS)[number]

interface ConceptRule {
  readonly traitId: ConceptTraitId
  readonly label: string
  readonly color: string
  readonly terms: readonly string[]
}

const CONCEPT_RULES: readonly ConceptRule[] = [
  {
    traitId: 'ego',
    label: 'Ego',
    color: '#c2410c',
    terms: ['bold', 'ambitious', 'competitive', 'rival', 'solo', 'ego', 'proud', 'daring', 'risk', 'risky', 'confident', 'alpha', 'swagger', 'fearless', 'reckless'],
  },
  {
    traitId: 'discipline',
    label: 'Discipline',
    color: '#0f766e',
    terms: ['calm', 'planned', 'planner', 'methodical', 'structured', 'discipline', 'disciplined', 'careful', 'steady', 'patient', 'order', 'efficient', 'cautious', 'strategic', 'composed', 'focused'],
  },
  {
    traitId: 'talent',
    label: 'Talent',
    color: '#4f46e5',
    terms: ['clever', 'creative', 'talent', 'talented', 'gifted', 'brilliant', 'agile', 'adaptable', 'adaptive', 'quick', 'sharp', 'fast', 'smart', 'inventive', 'improviser', 'intuitive', 'prodigy'],
  },
  {
    traitId: 'hard-work',
    label: 'Hard Work',
    color: '#15803d',
    terms: ['diligent', 'hardworking', 'worker', 'reliable', 'gritty', 'frugal', 'persistent', 'loyal', 'team', 'cooperative', 'helper', 'supportive', 'resilient', 'earnest', 'industrious', 'workhorse'],
  },
  {
    traitId: 'obsession',
    label: 'Obsession',
    color: '#be123c',
    terms: ['obsessed', 'obsessive', 'intense', 'relentless', 'stubborn', 'single-minded', 'fixated', 'perfectionist', 'driven', 'dogged', 'tunnel', 'fanatic', 'puzzle', 'deep'],
  },
  {
    traitId: 'motivation',
    label: 'Motivation',
    color: '#b45309',
    terms: ['curious', 'energetic', 'motivated', 'eager', 'explorer', 'upbeat', 'social', 'friendly', 'optimistic', 'enthusiastic', 'spark', 'keen', 'spirited', 'adventurous', 'cheerful'],
  },
] as const

export interface ConceptDraft {
  readonly id: string
  readonly name: string
  readonly color: string
  readonly traits: readonly { readonly traitId: ConceptTraitId; readonly intensity: number }[]
}

export type ConceptBudgetMode =
  | { readonly mode: 'unrestricted' }
  | { readonly mode: 'equal'; readonly budget: number }

export type ConceptBuildResult =
  | {
      readonly ok: true
      readonly draft: ConceptDraft
      readonly matchedKeywords: readonly string[]
      readonly dominantLabel: string
      readonly summary: string
    }
  | { readonly ok: false; readonly message: string }

function toSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  if (!cleaned) return ''
  return (/^[a-z]/.test(cleaned) ? cleaned : `agent-${cleaned}`).slice(0, 48).replace(/-+$/g, '')
}

function roundStep(value: number): number {
  return Math.max(0, Math.min(1, Math.round(value * 20) / 20))
}

/**
 * Deterministically convert a plain-text character concept into a validated
 * fictional trait mix respecting the active Balanced or Sandbox budget mode.
 */
export function buildConceptCharacter(input: {
  readonly name: string
  readonly description: string
  readonly budgetMode: ConceptBudgetMode
}): ConceptBuildResult {
  const description = input.description.trim()
  if (!description) {
    return { ok: false, message: 'Describe a style first, e.g. "calm cooperative planner" or "bold curious explorer".' }
  }
  const tokens = description
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .filter(Boolean)

  const hits = new Map<ConceptTraitId, number>()
  const matchedKeywords: string[] = []
  const seenKeywords = new Set<string>()

  for (const token of tokens) {
    for (const rule of CONCEPT_RULES) {
      if (rule.terms.includes(token)) {
        hits.set(rule.traitId, (hits.get(rule.traitId) ?? 0) + 1)
        if (!seenKeywords.has(token)) {
          seenKeywords.add(token)
          matchedKeywords.push(token)
        }
      }
    }
  }

  if (matchedKeywords.length === 0) {
    return {
      ok: false,
      message: 'No matching trait cues found. Try words like bold, calm, clever, cooperative, relentless, curious, planner, or team.',
    }
  }

  const maxHits = Math.max(...hits.values())
  const dominant = CONCEPT_RULES.find(rule => (hits.get(rule.traitId) ?? 0) === maxHits) ?? CONCEPT_RULES[0]!
  const name = input.name.trim() || `${dominant.label} Sketch`
  const id = toSlug(name) || `concept-${dominant.traitId}`

  const rawTraits = CONCEPT_RULES.map(rule => {
    const count = hits.get(rule.traitId) ?? 0
    if (count === 0) return { traitId: rule.traitId, intensity: 0 }
    return { traitId: rule.traitId, intensity: roundStep(0.45 + Math.min(0.55, count * 0.25)) }
  })

  const traits = input.budgetMode.mode === 'equal'
    ? fitTraitsToBudget(
        rawTraits,
        Math.max(0, Math.min(CONCEPT_RULES.length, input.budgetMode.budget)),
      ).map(entry => ({ traitId: entry.traitId as ConceptTraitId, intensity: entry.intensity }))
    : rawTraits.filter(entry => entry.intensity > 0)

  const summary = traits
    .filter(entry => entry.intensity > 0)
    .sort((a, b) => b.intensity - a.intensity)
    .map(entry => {
      const label = CONCEPT_RULES.find(rule => rule.traitId === entry.traitId)?.label ?? entry.traitId
      return `${label} ${entry.intensity.toFixed(2)}`
    })
    .join(' · ')

  return {
    ok: true,
    draft: { id, name: name.slice(0, 80), color: dominant.color, traits },
    matchedKeywords,
    dominantLabel: dominant.label,
    summary: summary || 'Neutral (0.00 budget)',
  }
}
