interface SparklineProps {
  data: number[]
  max?: number
  color?: string
  fill?: boolean
  height?: number
  /**
   * How many points a full line has. Fewer than that are drawn against the
   * right edge, so a chart that has only just started shows a short line
   * where the latest readings are, not two readings stretched over the width
   * or a padded run of zeros that never happened.
   */
  slots?: number
}

export function Sparkline({
  data,
  max,
  color = 'var(--accent)',
  fill = true,
  height = 44,
  slots
}: SparklineProps): React.JSX.Element {
  const w = 100
  const h = 100
  const peak = max ?? Math.max(1, ...data)
  const span = slots && slots > data.length ? slots : data.length
  const step = span > 1 ? w / (span - 1) : w
  const offset = (span - data.length) * step
  const pts = data.map((v, i) => `${(offset + i * step).toFixed(2)},${(h - (v / peak) * h).toFixed(2)}`)
  const line = data.length ? `M${pts.join(' L')}` : ''
  const area = data.length ? `${line} L${w},${h} L${offset.toFixed(2)},${h} Z` : ''
  return (
    <svg
      className="spark"
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      style={{ height }}
    >
      {fill && data.length > 1 && <path d={area} fill={color} opacity={0.12} />}
      {data.length > 1 && <path d={line} fill="none" stroke={color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />}
    </svg>
  )
}
