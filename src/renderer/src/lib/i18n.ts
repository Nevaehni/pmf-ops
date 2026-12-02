import { englishT, type Translate } from '../../../shared/i18n'

// The renderer's way to the strings in shared/locales/en.json. OpsMaxx is
// English only, so both of these are the English catalog.

/** Look up UI text from lib/ and store/ code, or anywhere outside a component. */
export const t: Translate = englishT

/** The same lookup, for components. */
export function useT(): Translate {
  return t
}
