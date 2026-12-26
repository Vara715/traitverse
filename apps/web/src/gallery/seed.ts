import { CURATED_SCENARIOS } from '@traitverse/content/catalog/index'
import { BASE_TRAITS } from '../setup/setupModel'
import { utf8ByteLength } from '../sharing/json'
import type { GalleryItemRecord } from './types'

const SEED_TIMESTAMP = '2026-12-26T00:00:00.000Z'

function tagFromText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
}

function deterministicHashHex(input: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  let h3 = 0x85ebca6b
  let h4 = 0xc2b2ae35
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 0x01000193)
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b)
    h3 = Math.imul(h3 ^ (ch * 31), 0xc2b2ae35)
    h4 = Math.imul(h4 ^ (ch + 17), 0x27d4eb2f)
  }
  const part = (n: number) => (n >>> 0).toString(16).padStart(8, '0')
  return `${part(h1)}${part(h2)}${part(h3)}${part(h4)}${part(h1 ^ h3)}${part(h2 ^ h4)}${part(h1 + h2)}${part(h3 + h4)}`
}

/**
 * Local read-only curated gallery entries built from built-in scenarios and traits.
 * Never uploaded or published externally; keeps offline browsing immediately useful.
 */
export function buildCuratedGallerySeed(): readonly GalleryItemRecord[] {
  const mapItems: GalleryItemRecord[] = CURATED_SCENARIOS.map((entry) => {
    const canonical = JSON.stringify(entry.configuration)
    const tags = entry.mechanics
      .map(tagFromText)
      .filter(Boolean)
      .slice(0, 4)
    return {
      id: `curated_map_${entry.id}`,
      kind: 'map',
      title: entry.name,
      summary: entry.description.slice(0, 280),
      tags: tags.length > 0 ? tags : ['curated'],
      attribution: {
        authorId: 'traitverse-curated',
        authorName: 'Traitverse Curated',
        license: 'MIT',
        note: 'Built-in local scenario bundled with this app (offline ready).',
      },
      status: 'published',
      payload: entry.configuration,
      payloadBytes: utf8ByteLength(canonical),
      contentHash: deterministicHashHex(canonical),
      createdAt: SEED_TIMESTAMP,
      updatedAt: SEED_TIMESTAMP,
      source: 'curated',
    }
  })

  const traitItems: GalleryItemRecord[] = BASE_TRAITS.slice(0, 6).map((trait) => {
    const canonical = JSON.stringify(trait)
    return {
      id: `curated_trait_${trait.id}`,
      kind: 'trait',
      title: trait.name,
      summary: trait.description.slice(0, 280),
      tags: ['trait', 'curated'],
      attribution: {
        authorId: 'traitverse-curated',
        authorName: 'Traitverse Curated',
        license: 'MIT',
        note: 'Built-in local trait preset bundled with this app (offline ready).',
      },
      status: 'published',
      payload: trait,
      payloadBytes: utf8ByteLength(canonical),
      contentHash: deterministicHashHex(canonical),
      createdAt: SEED_TIMESTAMP,
      updatedAt: SEED_TIMESTAMP,
      source: 'curated',
    }
  })

  return [...mapItems, ...traitItems]
}
