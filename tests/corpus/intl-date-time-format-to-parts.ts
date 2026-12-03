// @requires-icu
// DateTimeFormat.formatToParts reports the formatted text split into
// ECMA-402 part records, and their values reassemble into format()'s text.
const date = new Date(Date.UTC(2024, 0, 2, 15, 4, 5, 678));
const cases: [string, Intl.DateTimeFormatOptions][] = [
  ["en-US", { dateStyle: "full", timeStyle: "long", timeZone: "UTC" }],
  ["en-US", { dateStyle: "short", timeStyle: "short", timeZone: "UTC" }],
  ["de-DE", { year: "numeric", month: "long", day: "2-digit", timeZone: "UTC" }],
  ["fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }],
  ["ja-JP", { dateStyle: "full", timeStyle: "medium", timeZone: "UTC" }],
  ["ar-EG", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }],
  ["hi-IN", { hour: "numeric", minute: "numeric", hour12: true, timeZone: "UTC" }],
  ["zh-CN", { year: "numeric", month: "numeric", day: "numeric", weekday: "short", timeZone: "UTC" }],
  ["es-ES", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: "UTC" }],
  ["ru-RU", { year: "2-digit", month: "2-digit", day: "2-digit", era: "short", timeZone: "UTC" }],
  ["pt-BR", { fractionalSecondDigits: 3, hour: "numeric", minute: "numeric", second: "numeric", hour12: false, timeZone: "UTC" }],
  ["en-GB", { timeZoneName: "short", hour: "numeric", minute: "numeric", timeZone: "UTC" }],
  ["en-GB", { timeZoneName: "long", hour: "numeric", minute: "numeric", timeZone: "UTC" }],
];
for (const [locale, options] of cases) {
  const formatter = new Intl.DateTimeFormat(locale, options);
  const parts = formatter.formatToParts(date);
  const joined = parts.map((part) => part.value).join("");
  console.log(locale, JSON.stringify(parts), JSON.stringify(joined), JSON.stringify(formatter.format(date)));
}
