import en from './locales/en.json'

// The app's UI text, for main and the renderer alike. PMF Ops is English only:
// every user-visible string lives in `./locales/en.json`, one flat object with
// `{{name}}` placeholders and plural forms as `key_one` / `key_other`. Keeping
// the wording there rather than inline puts it in one place and type-checks
// every key (`MessageKey`), so a mistyped key fails `typecheck`.

export type Messages = Record<string, string>
type PluralSuffix = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other'
type BaseKey<K> = K extends `${infer B}_${PluralSuffix}` ? B : K
/** Every key en.json has, with plural forms folded to their base key. */
export type MessageKey = BaseKey<keyof typeof en>
export type Vars = Record<string, string | number>
export type Translate = (key: MessageKey, vars?: Vars) => string

const plurals = new Intl.PluralRules('en')

function lookup(messages: Messages, key: string, vars?: Vars): string | undefined {
  if (typeof vars?.count === 'number') {
    return messages[`${key}_${plurals.select(vars.count)}`] ?? messages[`${key}_other`] ?? messages[key]
  }
  return messages[key]
}

/** `key` from `messages`, with `{{name}}` filled in from `vars`. A key that is
 *  not there comes back as itself rather than as a blank. */
export function translate(messages: Messages, key: MessageKey, vars?: Vars): string {
  const msg = lookup(messages, key, vars) ?? key
  if (!vars) return msg
  return msg.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole
  )
}

export const englishT: Translate = (key, vars) => translate(en, key, vars)

/**
 * Shared code's translator, for text a user reads. It is `englishT`, since
 * English is the only language, but call sites keep the two names apart:
 * `st()` marks UI text, `englishT` marks text that is stored or sent on (group
 * names saved with a grant, job titles, webhook summaries).
 */
export const st: Translate = englishT

/**
 * A lookup table of UI text built from keys, for a table defined at import.
 * Callers index it as before (`TABLE[id]`); each value is read through st() on
 * access.
 */
export function translatedTable<K extends string>(keys: Record<K, MessageKey>): Record<K, string> {
  return Object.defineProperties(
    {} as Record<K, string>,
    Object.fromEntries(Object.entries<MessageKey>(keys).map(([k, key]) => [k, { get: () => st(key), enumerable: true }]))
  )
}

/**
 * An error whose message is a sentence from en.json, carrying the key and
 * values it was built from. Code that has to react to one particular failure
 * should match on a code, not on this message.
 */
export class LocalizedError extends Error {
  constructor(
    readonly key: MessageKey,
    readonly vars?: Vars
  ) {
    super(englishT(key, vars))
  }
}
