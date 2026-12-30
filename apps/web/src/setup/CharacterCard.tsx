import { useMemo } from 'react'
import { computeEffectiveDimensionsFromTraits } from '@traitverse/core/personality/index'
import type { CharacterTemplate, TraitDefinition } from '@traitverse/schema/index'
import type { CapabilityValues } from '@traitverse/content/characters/index'
import { CAPABILITY_KEYS, CAPABILITY_LABELS, DIMENSION_LABELS, TRAIT_DIMENSION_KEYS } from './setupModel'

interface PreviewProps {
  readonly character: CharacterTemplate
  readonly catalog: readonly TraitDefinition[]
  readonly values: CapabilityValues
}

const axes = ['planning', 'learningRate', 'curiosity', 'cooperation', 'persistence', 'adaptability'] as const
const affinities = [
  ['planning', 'Navigation'], ['learningRate', 'Inspection'], ['curiosity', 'Exploration'],
  ['selfControl', 'Rest'], ['emotionalStability', 'Waiting'],
  ['resourceEfficiency', 'Collecting'], ['adaptability', 'Replanning'],
] as const

const signed = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(2)}`
function point(index: number, length: number) {
  const angle = index * Math.PI / 3
  return [96 + length * Math.sin(angle), 82 - length * Math.cos(angle)]
}

export function CharacterPreview({ character, catalog, values }: PreviewProps) {
  const dimensions = useMemo(
    () => computeEffectiveDimensionsFromTraits({ assignments: character.traits, catalog }).values,
    [character.traits, catalog],
  )
  return (
    <section className="tv-radar" aria-label={`Behavior preview for ${character.name}`}>
      <div>
        <h4>{character.name} · starting tendencies</h4>
        <svg viewBox="0 0 192 164" aria-hidden="true">
          {[28, 56].map(radius => <polygon key={radius} points={axes.map((_, i) => point(i, radius).join(',')).join(' ')}
            fill="none" stroke="#80ada0" strokeDasharray={radius === 28 ? '3 2' : undefined} />)}
          {axes.map((key, i) => {
            const [x, y] = point(i, 56)
            const [tx, ty] = point(i, 72)
            return <g key={key}>
              <line x1={96} y1={82} x2={x} y2={y} stroke="#b4d2cb" />
              <text x={tx} y={ty} fontSize={9} textAnchor="middle" dominantBaseline="middle" fill="#163d38">
                {DIMENSION_LABELS[key]}
              </text>
            </g>
          })}
          <polygon points={axes.map((key, i) => point(i, 28 * (1 + dimensions[key])).join(',')).join(' ')}
            fill={character.color} fillOpacity={0.38} stroke="#16483e" strokeWidth={1.5} />
        </svg>
        <p>Neutral is the dashed ring. The center is −1 and the edge is +1.</p>
      </div>
      <div className="tv-attributes">
        {TRAIT_DIMENSION_KEYS.map(key => <div key={key}>
          <span>{DIMENSION_LABELS[key]}</span>
          <span className="tv-meter" aria-hidden="true"><i style={{
            left: `${50 + Math.min(dimensions[key], 0) * 50}%`,
            width: `${Math.abs(dimensions[key]) * 50}%`, background: dimensions[key] < 0 ? '#bb521a' : '#047864',
          }} /></span>
          <b>{signed(dimensions[key])}</b>
        </div>)}
        <details>
          <summary>All capabilities</summary>
          {CAPABILITY_KEYS.map(key => <p key={key}>{CAPABILITY_LABELS[key]} · {Math.round(values[key] * 100)}%</p>)}
        </details>
      </div>
    </section>
  )
}

interface CardProps extends PreviewProps {
  readonly active: boolean
  readonly included: boolean
  readonly disabled: boolean
  readonly onToggle: (checked: boolean) => void
  readonly onEdit: () => void
}

export function CharacterCard({ character, catalog, values, active, included, disabled, onToggle, onEdit }: CardProps) {
  const dimensions = useMemo(
    () => computeEffectiveDimensionsFromTraits({ assignments: character.traits, catalog }).values,
    [character.traits, catalog],
  )
  const sorted = [...TRAIT_DIMENSION_KEYS].sort((a, b) => dimensions[b] - dimensions[a])
  const high = sorted[0]!
  const low = sorted[sorted.length - 1]!
  const [axis, tendency] = [...affinities].sort(([a], [b]) => dimensions[b] - dimensions[a])[0]!
  const traits = character.traits.filter(t => t.intensity > 0).sort((a, b) => b.intensity - a.intensity)
  const composition = traits.flatMap(entry => {
    const trait = catalog.find(item => item.id === entry.traitId)
    return trait ? [{ ...entry, trait }] : []
  })
  const mix = composition.map(entry => `${entry.trait.name} ${entry.intensity.toFixed(2)}`).join(' · ')
  return (
    <article className="tv-character" data-active={active} data-included={included}>
      <div className="tv-identity">
        <span className="tv-orb" style={{ color: character.color }} aria-hidden="true" />
        <div>
          <strong>{character.name}</strong>
          <span>{composition[0]?.trait.name ?? 'Neutral'} · {character.id}</span>
        </div>
        <input type="checkbox" checked={included} disabled={disabled}
          aria-label={`Include ${character.name} in roster`} onChange={event => onToggle(event.target.checked)} />
      </div>
      <div className="tv-composition" role="img" aria-label={mix || 'No active traits'} title={mix}>
        {composition.map(({ intensity, trait }) => <span key={trait.id} style={{ flex: intensity, background: trait.color }} />)}
      </div>
      <p>{dimensions[axis] > 0 ? `${tendency} bias ${signed(dimensions[axis])}` : 'No positive action bias'}</p>
      <p>High · {DIMENSION_LABELS[high]} {signed(dimensions[high])}</p>
      <p>Low · {DIMENSION_LABELS[low]} {signed(dimensions[low])}</p>
      <p>Speed {Math.round(values.moveSpeed * 100)}% · Sight {Math.round(values.perceptionRange * 100)}%</p>
      <details><summary>Trait mix</summary><p>{mix || 'No active traits'}</p></details>
      <button type="button" disabled={!included && disabled} aria-pressed={active}
        aria-label={included ? `Edit traits for ${character.name}` : `Add ${character.name} to roster`}
        onClick={() => {
          if (!included) onToggle(true)
          onEdit()
        }}>
        {active ? 'Editing' : included ? 'Customize' : 'Add to roster'}
      </button>
    </article>
  )
}
