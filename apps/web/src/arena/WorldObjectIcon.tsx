import { memo } from 'react'
import type { ObjectKindKey } from './spectatorModel'

export interface WorldObjectIconProps {
  readonly kind: ObjectKindKey
  readonly active?: boolean | undefined
  readonly size?: number | undefined
}

export const WorldObjectIcon = memo(function WorldObjectIcon({
  kind,
  active = true,
  size = 16,
}: WorldObjectIconProps) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 20 20',
    'aria-hidden': true as const,
    className: 'shrink-0',
  }

  switch (kind) {
    case 'wall':
      return (
        <svg {...common}>
          <rect x="2" y="3" width="16" height="14" rx="2" fill={active ? '#334155' : 'none'} stroke="#0f172a" strokeWidth="1.8" strokeDasharray={active ? undefined : '3 2'} />
          {active && (
            <>
              <line x1="2" y1="8" x2="18" y2="8" stroke="#64748b" strokeWidth="1.2" />
              <line x1="2" y1="13" x2="18" y2="13" stroke="#64748b" strokeWidth="1.2" />
              <line x1="10" y1="3" x2="10" y2="8" stroke="#64748b" strokeWidth="1.2" />
              <line x1="6" y1="8" x2="6" y2="13" stroke="#64748b" strokeWidth="1.2" />
              <line x1="14" y1="8" x2="14" y2="13" stroke="#64748b" strokeWidth="1.2" />
            </>
          )}
        </svg>
      )
    case 'gate':
      return (
        <svg {...common}>
          <rect x="3" y="2" width="14" height="16" rx="2" fill={active ? '#d97706' : '#dcfce7'} stroke={active ? '#78350f' : '#15803d'} strokeWidth="1.8" strokeDasharray={active ? undefined : '3 2'} />
          {active ? (
            <>
              <line x1="7" y1="2" x2="7" y2="18" stroke="#fef3c7" strokeWidth="1.4" />
              <line x1="13" y1="2" x2="13" y2="18" stroke="#fef3c7" strokeWidth="1.4" />
            </>
          ) : (
            <path d="M6.5 10l2.5 2.5 4.5-5" fill="none" stroke="#15803d" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
          )}
        </svg>
      )
    case 'switch':
      return (
        <svg {...common}>
          <rect x="2.5" y="4.5" width="15" height="11" rx="5.5" fill={active ? '#15803d' : '#7c3aed'} stroke={active ? '#14532d' : '#4c1d95'} strokeWidth="1.6" />
          <circle cx={active ? 12.2 : 7.8} cy="10" r="3.4" fill="#ffffff" />
        </svg>
      )
    case 'resource':
      return (
        <svg {...common}>
          <circle cx="10" cy="10" r="7.2" fill={active ? '#0d9488' : '#f1f5f9'} stroke={active ? '#115e59' : '#94a3b8'} strokeWidth="1.8" />
          {active && <path d="M10 6.5v7M6.5 10h7" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" />}
        </svg>
      )
    case 'puzzle':
      return (
        <svg {...common}>
          <rect x="3" y="3" width="14" height="14" rx="3" fill={active ? '#e0e7ff' : '#f1f5f9'} stroke={active ? '#4338ca' : '#64748b'} strokeWidth="1.8" />
          <path d="M10 6.5a2 2 0 0 1 1.4 3.4c-.8.7-1.4 1-1.4 1.8" fill="none" stroke={active ? '#312e81' : '#64748b'} strokeWidth="1.7" strokeLinecap="round" />
          <circle cx="10" cy="14" r="1" fill={active ? '#312e81' : '#64748b'} />
        </svg>
      )
    case 'rest':
      return (
        <svg {...common}>
          <rect x="2.5" y="3.5" width="15" height="13" rx="4" fill="#e0f2fe" stroke="#0369a1" strokeWidth="1.7" />
          <path d="M11.8 6.5a3.7 3.7 0 1 0 1.4 6.6 3.1 3.1 0 1 1-1.4-6.6Z" fill="#0284c7" />
        </svg>
      )
    case 'checkpoint':
      return (
        <svg {...common}>
          <line x1="6" y1="3" x2="6" y2="17" stroke="#0f766e" strokeWidth="2" strokeLinecap="round" />
          <path d="M6 4h9l-2.4 3.5L15 11H6Z" fill={active ? '#2dd4bf' : '#cbd5e1'} stroke="#0f766e" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
      )
    case 'goal':
      return (
        <svg {...common}>
          <rect x="2.5" y="2.5" width="15" height="15" rx="3" fill="#dcfce7" stroke="#15803d" strokeWidth="1.8" />
          <rect x="4" y="4" width="4" height="4" fill="#15803d" />
          <rect x="12" y="4" width="4" height="4" fill="#15803d" />
          <rect x="8" y="8" width="4" height="4" fill="#15803d" />
          <rect x="4" y="12" width="4" height="4" fill="#15803d" />
          <rect x="12" y="12" width="4" height="4" fill="#15803d" />
        </svg>
      )
  }
})
