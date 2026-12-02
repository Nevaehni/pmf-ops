import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Reported: the Add/Edit Server dialog scrolled both ways. Sideways because
// `.field-row` was `1fr 1fr`, whose minimum is each input's ~20-character
// intrinsic width, and Port + Username sat in a field-row inside half of
// another one. Measured in the running app: 677px of content in a 608px body,
// and 1288px of it in 671px. Now 948px wide in a 948px body, and 711px tall.

const css = readFileSync(join(__dirname, '../src/renderer/src/styles/global.css'), 'utf8')
const rule = (selector: string): string => {
  const at = css.indexOf(`\n${selector} {`)
  expect(at, selector).toBeGreaterThan(-1)
  return css.slice(at, css.indexOf('}', at))
}

describe('dialog layout', () => {
  it('lets side-by-side fields shrink instead of widening the dialog', () => {
    expect(rule('.field-row')).toContain('repeat(2, minmax(0, 1fr))')
    expect(rule('.field')).toContain('min-width: 0')
    expect(rule('.modal-body')).toContain('overflow-x: hidden')
    expect(rule('.modal-body > *')).toContain('min-width: 0')
  })

  it('lays the server dialog out in two columns, at the large size', () => {
    const src = readFileSync(join(__dirname, '../src/renderer/src/components/connections/AddServerModal.tsx'), 'utf8')
    expect(src).toContain('size="lg"')
    expect(src.match(/className="form-col"/g)).toHaveLength(2)
    expect(src).toContain('field-row host-row')
    expect(rule('.form-cols')).toContain('repeat(2, minmax(0, 1fr))')
  })
})
