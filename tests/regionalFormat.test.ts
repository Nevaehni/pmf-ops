import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { load } from 'js-yaml'
import { regionalEnglish } from '../src/main/services/locale'
import { setDefaultFormatLocale } from '../src/renderer/src/lib/regionalFormat'

// The app is English only, but a date should still read the way the rest of the
// user's computer writes it: English words, the computer's layout.
const at = new Date(2026, 11, 2, 14, 30, 0)

describe('regionalEnglish', () => {
  it('is English for the computer region', () => {
    expect(regionalEnglish('nl-NL')).toBe('en-NL')
    expect(regionalEnglish('de-DE')).toBe('en-DE')
    expect(regionalEnglish('en-US')).toBe('en-US')
    expect(regionalEnglish('en-GB')).toBe('en-GB')
    // A language with no region: the region it is usually written in.
    expect(regionalEnglish('nl')).toBe('en-NL')
  })

  it('keeps the computer clock where the English layout differs', () => {
    // French Canada is 24-hour; en-CA on its own is not.
    expect(at.toLocaleTimeString(regionalEnglish('fr-CA'))).toBe('14:30:00')
  })

  it('keeps the computer order of day, month and year where ICU has no English for the region', () => {
    expect(at.toLocaleDateString(regionalEnglish('zh-CN'))).toBe('2026/12/02')
    expect(at.toLocaleDateString(regionalEnglish('pt-BR'))).toBe('02/12/2026')
    expect(at.toLocaleTimeString(regionalEnglish('ko-KR'))).toMatch(/^2:30:00\sPM$/i)
  })

  it('falls back to US English when the OS gives nothing usable', () => {
    expect(regionalEnglish('')).toBe('en-US')
    expect(regionalEnglish('not a locale')).toBe('en-US')
  })
})

describe('setDefaultFormatLocale', () => {
  let undo = (): void => {}
  afterEach(() => undo())

  it('formats every call that names no locale in it', () => {
    undo = setDefaultFormatLocale('en-NL')
    expect(at.toLocaleString()).toBe('02/12/2026, 14:30:00')
    expect(at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })).toBe('2 Dec')
    expect(at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })).toBe('14:30')
    expect((1234567.5).toLocaleString()).toBe('1.234.567,5')
  })

  it('leaves a call that names a locale alone', () => {
    undo = setDefaultFormatLocale('en-NL')
    expect(at.toLocaleString('en-US')).toMatch(/^12\/2\/2026, 2:30:00\sPM$/)
  })

  it('can be undone', () => {
    const before = at.toLocaleString()
    setDefaultFormatLocale('en-NL')()
    expect(at.toLocaleString()).toBe(before)
  })
})

describe('the app runs in English', () => {
  type Builder = { electronLanguages?: string[]; nsis: { multiLanguageInstaller?: boolean; installerLanguages?: string[] } }
  const builder = load(readFileSync('electron-builder.yml', 'utf8')) as Builder

  it('starts Chromium in English, unconditionally', () => {
    // At column 0: inside a platform check it would only hold somewhere.
    expect(readFileSync('src/main/index.ts', 'utf8')).toMatch(/^app\.commandLine\.appendSwitch\('lang', 'en-US'\)$/m)
  })

  it('ships only Chromium English', () => {
    expect(builder.electronLanguages).toEqual(['en'])
  })

  it('builds an English-only Windows installer', () => {
    expect(builder.nsis.multiLanguageInstaller).toBe(false)
    expect(builder.nsis.installerLanguages).toEqual(['en_US'])
  })
})
