// Dates, times and numbers on screen: in English, laid out the way this
// computer lays them out (day or month first, 12- or 24-hour, `1.234,5` or
// `1,234.5`).
//
// Chromium runs in English (main starts it with `--lang=en-US`), so a bare
// `toLocaleString()` would otherwise come out the US way on every machine.
// Main works out the English for the computer's region (`regionalEnglish` in
// services/locale.ts, e.g. `en-NL`) and this makes it the default for every
// call that names no locale. A call that names one keeps it. The time zone is
// the computer's either way; it never depends on the locale.

type Formatter = (this: unknown, locales?: Intl.LocalesArgument, options?: object) => string

const TARGETS: [object, string][] = [
  [Date.prototype, 'toLocaleString'],
  [Date.prototype, 'toLocaleDateString'],
  [Date.prototype, 'toLocaleTimeString'],
  [Number.prototype, 'toLocaleString']
]

// `undefined` and `[]` both mean "the default locale" to these calls.
const namesNoLocale = (locales: unknown): boolean =>
  locales === undefined || (Array.isArray(locales) && locales.length === 0)

/** Make `locale` the default for the calls above. Returns the undo, for tests. */
export function setDefaultFormatLocale(locale: string): () => void {
  const undo = TARGETS.map(([target, name]) => {
    const proto = target as Record<string, Formatter>
    const original = proto[name]
    proto[name] = function (locales, options) {
      return original.call(this, namesNoLocale(locales) ? locale : locales, options)
    }
    return () => {
      proto[name] = original
    }
  })
  return () => undo.forEach((u) => u())
}
