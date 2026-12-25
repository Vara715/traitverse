import type { GenerationTemplateDescriptor, GenerationTemplateId } from './types'

export const GENERATION_TEMPLATES: readonly GenerationTemplateDescriptor[] = Object.freeze([
  {
    id: 'lanes',
    name: 'Seeded Lanes',
    description: 'Open multi-lane course with a central checkpoint, unlockable gate feature and collectible resources.',
  },
  {
    id: 'gauntlet',
    name: 'Seeded Gauntlet',
    description: 'Alternating wall baffles that weave participants toward a shared goal.',
  },
  {
    id: 'courtyard',
    name: 'Seeded Courtyard',
    description: 'Broad courtyard layout with spread obstacles, checkpoints and resource stations.',
  },
])

export const GENERATION_TEMPLATE_IDS: readonly GenerationTemplateId[] = Object.freeze(
  GENERATION_TEMPLATES.map(template => template.id),
)

export function isGenerationTemplateId(value: unknown): value is GenerationTemplateId {
  return typeof value === 'string' && GENERATION_TEMPLATE_IDS.includes(value as GenerationTemplateId)
}

export function selectGenerationTemplate(seed: number, requested?: GenerationTemplateId): GenerationTemplateId {
  if (requested !== undefined && isGenerationTemplateId(requested)) return requested
  const index = Math.abs(Math.trunc(seed)) % GENERATION_TEMPLATES.length
  return GENERATION_TEMPLATES[index]!.id
}

export function getGenerationTemplate(id: GenerationTemplateId): GenerationTemplateDescriptor {
  return GENERATION_TEMPLATES.find(template => template.id === id) ?? GENERATION_TEMPLATES[0]!
}
