// @requires-icu
// formatRange and formatRangeToParts: the text, and the parts with their
// source (shared, startRange, endRange), for NumberFormat and DateTimeFormat.
const numbers: [string, Intl.NumberFormatOptions, number, number][] = [
  ["en-US", {}, 3, 5],
  ["en-US", {}, 1234, 1237],
  ["en-US", {}, 3.14, 3.1],
  ["en-US", { maximumFractionDigits: 0 }, 3.14, 3.1],
  ["en-US", { style: "currency", currency: "USD" }, 3, 5],
  ["en-US", { style: "currency", currency: "USD" }, 1234, 5678],
  ["en-US", { style: "percent" }, 0.03, 0.05],
  ["en-US", { notation: "compact" }, 1200, 4500],
  ["en-US", { style: "unit", unit: "meter" }, 3, 5],
  ["en-US", { style: "unit", unit: "percent" }, 0.1, 0.2],
  ["de-DE", {}, 1234, 1237],
  ["ja-JP", { style: "currency", currency: "JPY" }, 1234, 5678],
  ["ar-EG", {}, 3, 5],
  ["en-US", {}, -3, 5],
  ["en-US", {}, 5, 5],
];
for (const [locale, options, a, b] of numbers) {
  const formatter = new Intl.NumberFormat(locale, options);
  console.log("N", locale, JSON.stringify(options), a, b, JSON.stringify(formatter.formatRange(a, b)),
              JSON.stringify(formatter.formatRangeToParts(a, b)));
}

const date = (y: number, m: number, d: number, h = 0, mi = 0) => Date.UTC(y, m - 1, d, h, mi);
const dates: [string, Intl.DateTimeFormatOptions, number, number][] = [
  ["en-US", { month: "short", day: "numeric", timeZone: "UTC" }, date(2024, 1, 2), date(2024, 1, 5)],
  ["en-US", { dateStyle: "medium", timeZone: "UTC" }, date(2024, 1, 2), date(2024, 1, 5)],
  ["en-US", { hour: "numeric", minute: "numeric", timeZone: "UTC" }, date(2024, 1, 2, 15, 4), date(2024, 1, 2, 17, 30)],
  ["de-DE", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }, date(2024, 1, 2), date(2024, 1, 5)],
  ["ja-JP", { dateStyle: "full", timeZone: "UTC" }, date(2024, 1, 2), date(2024, 1, 5)],
  ["en-US", { dateStyle: "short", timeZone: "UTC" }, date(2024, 1, 2), date(2024, 1, 2)],
  // Same day, different times: a date-only formatter still writes one date.
  ["en-US", { dateStyle: "short", timeZone: "UTC" }, date(2024, 1, 2, 1), date(2024, 1, 2, 23)],
  // A range goes through the formatter's own calendar: proleptic Gregorian
  // before the Julian cutover, and a locale's non-Gregorian calendar.
  ["en-US", { dateStyle: "long", timeZone: "UTC" }, date(1500, 2, 28), date(1500, 3, 2)],
  ["en-US-u-ca-japanese", { dateStyle: "long", timeZone: "UTC" }, date(2020, 1, 1), date(2021, 6, 1)],
];
for (const [locale, options, a, b] of dates) {
  const formatter = new Intl.DateTimeFormat(locale, options);
  console.log("D", locale, JSON.stringify(options), JSON.stringify(formatter.formatRange(a, b)),
              JSON.stringify(formatter.formatRangeToParts(a, b)));
}

// An undefined bound is a TypeError, not a RangeError: formatRange and
// formatRangeToParts both require both arguments.
const rangeFormatter = new Intl.DateTimeFormat("en-US");
const calls: [string, (first: any, second: any) => unknown][] = [
  ["formatRange", (first, second) => rangeFormatter.formatRange(first, second)],
  ["formatRangeToParts", (first, second) => rangeFormatter.formatRangeToParts(first, second)],
];
for (const [name, call] of calls) {
  const boundCases: any[][] = [
    [undefined, 5],
    [5, undefined],
    [undefined, undefined],
  ];
  for (const [first, second] of boundCases) {
    try {
      call(first, second);
      console.log("E", name, String(first), String(second), "no throw");
    } catch (error) {
      console.log("E", name, String(first), String(second), (error as Error).name,
                  (error as Error).message);
    }
  }
}
