import { memo } from 'react'
import type { AgentMood } from './spectatorModel'

export interface CharacterOrbProps {
  readonly color: string
  readonly name: string
  readonly mood?: AgentMood | undefined
  readonly size?: 'sm' | 'md' | 'lg' | undefined
  readonly energy?: number | undefined
  readonly evolving?: boolean | undefined
  readonly selected?: boolean | undefined
}

const SIZE_PX = {
  sm: 24,
  md: 32,
  lg: 44,
} as const

export const CharacterOrb = memo(function CharacterOrb({
  color,
  name,
  mood = 'focused',
  size = 'md',
  energy,
  evolving = false,
  selected = false,
}: CharacterOrbProps) {
  const px = SIZE_PX[size]
  const energyPct = energy === undefined ? null : Math.round(Math.max(0, Math.min(1, energy)) * 100)
  const initials = name.trim().slice(0, 2).toUpperCase() || '?'

  return (
    <span
      className={`tv-spec-orb tv-spec-orb--${size}`}
      data-mood={mood}
      data-evolving={evolving ? 'true' : 'false'}
      data-selected={selected ? 'true' : 'false'}
      style={{
        width: `${px}px`,
        height: `${px}px`,
        backgroundColor: color,
        color,
      }}
      aria-hidden="true"
    >
      <span className="tv-spec-orb__eyes" />
      {mood === 'victory' && <span className="tv-spec-orb__crown">★</span>}
      {mood === 'dnf' && <span className="tv-spec-orb__initials">{initials}</span>}
      {energyPct !== null && energyPct <= 25 && mood !== 'dnf' && (
        <span className="tv-spec-orb__low" />
      )}
    </span>
  )
})
