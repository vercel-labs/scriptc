// @requires-icu
// @env: LC_ALL=en_US.UTF-8,TZ=UTC
// The locale data a pack ships is part of its output: two ICU releases that
// share a code base still disagree on a currency symbol, a date separator or
// a weekday's case. These rows pin the ones a released pack has drifted on --
// ja-JP's yen sign and date spacing, zh-CN's date spacing, ru-RU's
// abbreviated month and lowercase short weekday, ar-EG's comma and the space
// before its day period -- plus the unit and percent shapes the UI SDK hands
// to Intl.NumberFormat, so a pack whose data file is missing or is another
// release fails here instead of printing a different string.
const when = new Date(Date.UTC(2026, 9, 16, 12, 34, 56))

const numberOptions: { locale: string; options: Intl.NumberFormatOptions; value: number }[] = [
  { locale: "ja-JP", options: { style: "currency", currency: "JPY" }, value: 1234.5678 },
  { locale: "en-US", options: { style: "currency", currency: "USD" }, value: 1840 },
  { locale: "de-DE", options: { style: "unit", unit: "gigabyte" }, value: 120 },
  { locale: "ja-JP", options: { style: "unit", unit: "gigabyte" }, value: 120 },
  { locale: "fr-FR", options: { style: "percent", maximumFractionDigits: 1 }, value: 0.8725 },
  { locale: "ar-EG", options: { style: "currency", currency: "USD" }, value: 1840 },
]
for (const row of numberOptions) {
  console.log(row.locale, new Intl.NumberFormat(row.locale, row.options).format(row.value))
}

const dateOptions: { locale: string; options: Intl.DateTimeFormatOptions }[] = [
  { locale: "ja-JP", options: { weekday: "long", year: "numeric", month: "long", day: "numeric" } },
  { locale: "zh-CN", options: { weekday: "long", year: "numeric", month: "long", day: "numeric" } },
  { locale: "ar-EG", options: { weekday: "long", year: "numeric", month: "long", day: "numeric" } },
  { locale: "ru-RU", options: { year: "numeric", month: "short", day: "numeric" } },
  { locale: "ru-RU", options: { weekday: "short" } },
  { locale: "de-DE", options: { year: "numeric", month: "short", day: "numeric" } },
]
for (const row of dateOptions) {
  const format = new Intl.DateTimeFormat(row.locale, { ...row.options, timeZone: "UTC" })
  console.log(row.locale, format.format(when))
}

const clock = new Intl.DateTimeFormat("ar-EG", { hour: "numeric", minute: "numeric", timeZone: "UTC" })
console.log("ar-EG", clock.format(when))
