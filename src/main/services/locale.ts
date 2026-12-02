import { englishT, type Translate } from '../../shared/i18n'

/**
 * Main's translator, for what main draws itself: the application menu, native
 * dialogs, trust prompts and notifications. English, like the rest of the app.
 */
export const mt: Translate = englishT

// Where ICU has no English for the region (China, Korea, Brazil, Russia,
// Turkey and a few more), the English layout that puts day, month and year in
// the order the computer does.
const SAME_ORDER: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = { year: 'en-JP', day: 'en-GB', month: 'en-US' }

const hourCycle = (locale: string): string | undefined =>
  new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hourCycle

/**
 * The locale the renderer formats dates, times and numbers in: English, laid
 * out the way this computer lays them out. `nl-NL` gives `en-NL`
 * (`02/12/2026, 14:30:00`), `en-US` stays `en-US`.
 *
 * `systemLocale` is `app.getSystemLocale()`: the OS's regional format, which is
 * not the same thing as its display language. The time zone is not part of
 * this; it is the computer's whatever the locale.
 */
export function regionalEnglish(systemLocale: string): string {
  let region: string | undefined
  try {
    region = new Intl.Locale(systemLocale).maximize().region
  } catch {
    // Not a locale tag at all.
  }
  if (!region) return 'en-US'

  const sameRegion = `en-${region}`
  let base = sameRegion
  if (new Intl.DateTimeFormat(sameRegion).resolvedOptions().locale !== sameRegion) {
    const first = new Intl.DateTimeFormat(systemLocale, { year: 'numeric', month: 'numeric', day: 'numeric' })
      .formatToParts(0)
      .find((p) => p.type === 'year' || p.type === 'month' || p.type === 'day')?.type
    base = (first && SAME_ORDER[first]) ?? 'en-GB'
  }
  // The computer's clock, 12- or 24-hour, where the English layout differs:
  // French Canada is 24-hour, en-CA is not.
  const hc = hourCycle(systemLocale)
  return hc && hc !== hourCycle(base) ? `${base}-u-hc-${hc}` : base
}
