// @vitest-environment jsdom
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Sparkline } from '../src/renderer/src/components/common/Sparkline'
import { mtimeLabel } from '../src/renderer/src/components/panel/SftpView'

/**
 * Small things on a server's tabs that read wrong before: a monitor chart
 * that began as a flat line of zeros nobody measured, and file dates with no
 * year.
 */

describe('a sparkline with fewer readings than it has room for', () => {
  const points = (svg: SVGElement): string[] =>
    (svg.querySelector('path[fill="none"]')?.getAttribute('d') ?? '').replace(/^M/, '').split(' L')

  it('draws them against the right edge, not stretched over the width', () => {
    const { container } = render(<Sparkline data={[10, 20]} max={100} slots={5} />)
    const [first, last] = points(container.querySelector('svg')!)
    expect(first.split(',')[0]).toBe('75.00')
    expect(last.split(',')[0]).toBe('100.00')
  })

  it('draws nothing at all before there are two readings', () => {
    const { container } = render(<Sparkline data={[42]} slots={40} />)
    expect(container.querySelectorAll('path')).toHaveLength(0)
  })

  it('spans the width when it is full, as before', () => {
    const { container } = render(<Sparkline data={[1, 2, 3]} max={3} />)
    expect(points(container.querySelector('svg')!)[0].split(',')[0]).toBe('0.00')
  })
})

describe('when a file was changed', () => {
  const now = new Date(2026, 11, 5, 15, 0)

  it('is a time today, a day this year, and has its year otherwise', () => {
    const today = mtimeLabel(new Date(2026, 11, 5, 9, 7).getTime(), now)
    const thisYear = mtimeLabel(new Date(2026, 2, 14, 9, 7).getTime(), now)
    const older = mtimeLabel(new Date(2023, 2, 14, 9, 7).getTime(), now)
    expect(today).toMatch(/09.07/)
    expect(today).not.toMatch(/2026|Dec/)
    expect(thisYear).toMatch(/14/)
    expect(thisYear).not.toMatch(/2026/)
    expect(older).toMatch(/2023/)
  })

  it('is a dash when the server did not say', () => {
    expect(mtimeLabel(0, now)).toBe('-')
  })
})
