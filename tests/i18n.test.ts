import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { LocalizedError, englishT, translate, type MessageKey, type Messages } from '../src/shared/i18n'

const en: Messages = JSON.parse(readFileSync('src/shared/locales/en.json', 'utf8'))
const PLURAL = /_(zero|one|two|few|many|other)$/
const base = (k: string): string => k.replace(PLURAL, '')

describe('the string catalog', () => {
  it('is English and nothing else', () => {
    // PMF Ops is English only. A second pack would be dead weight no setting
    // can reach, and a sign that someone is translating for nothing.
    expect(readdirSync('src/shared/locales').filter((f) => f.endsWith('.json'))).toEqual(['en.json'])
  })

  it('has no empty strings', () => {
    expect(Object.entries(en).filter(([, v]) => typeof v !== 'string' || !v.trim())).toEqual([])
  })

  it('gives every plural an _other form, which a count falls back to', () => {
    const plurals = new Set(Object.keys(en).filter((k) => PLURAL.test(k)).map(base))
    expect([...plurals].filter((b) => !(`${b}_other` in en))).toEqual([])
  })
})

describe('translate', () => {
  const k = 'x' as MessageKey

  it('picks the plural form English asks for, then _other', () => {
    const m = { x_one: '{{count}} file', x_other: '{{count}} files' }
    expect(translate(m, k, { count: 1 })).toBe('1 file')
    expect(translate(m, k, { count: 3 })).toBe('3 files')
    // No _one form: a count of one still finds _other rather than nothing.
    expect(translate({ x_other: '{{count}} files' }, k, { count: 1 })).toBe('1 files')
  })

  it('leaves a placeholder it has no value for, rather than printing "undefined"', () => {
    expect(translate({ k: 'Hi {{name}} {{other}}' }, 'k' as MessageKey, { name: 'Ana' })).toBe('Hi Ana {{other}}')
  })

  it('shows a missing key as itself rather than a blank', () => {
    expect(translate({}, 'no.such.key' as MessageKey)).toBe('no.such.key')
  })
})

describe('LocalizedError', () => {
  it('carries the English sentence as its message', () => {
    const key: MessageKey = 'menu.edit'
    expect(englishT(key)).toBe('Edit')
    expect(new LocalizedError(key).message).toBe('Edit')
  })
})
