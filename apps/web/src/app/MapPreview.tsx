import { memo } from 'react'
import type { Configuration } from '@traitverse/schema/index'

const paint = {
  wall: '#254a53', gate: '#df712c', switch: '#9f52c8', resource: '#13836e',
  goal: '#4bad40', checkpoint: '#93ceac', rest: '#3a99e6', puzzle: '#6663d3',
}

export const MapPreview = memo(function MapPreview({ config, label }: { config: Configuration; label?: string }) {
  const { width, height, objects, starts } = config.scenario
  return (
    <svg className="map-preview" viewBox={`-3 -3 ${width + 6} ${height + 6}`} role={label ? 'img' : undefined} aria-label={label} aria-hidden={!label}>
      <rect width={width} height={height} fill="#fff6d6" rx={2} />
      {objects.map(object => (
        <rect key={object.id} x={object.position.x} y={object.position.y}
          width={object.width} height={object.height} rx={0.6}
          opacity={object.active || object.kind === 'switch' ? 1 : 0.42}
          fill={paint[object.kind]}><title>{object.id}</title></rect>
      ))}
      {starts.map(start => (
        <circle key={start.templateId} cx={start.position.x} cy={start.position.y} r={1.6}
          stroke="#213b46" strokeWidth={0.55} fill={config.characters.find(c => c.id === start.templateId)?.color}><title>{start.templateId}</title></circle>
      ))}
    </svg>
  )
})
