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
];
for (const [locale, options, a, b] of dates) {
  const formatter = new Intl.DateTimeFormat(locale, options);
  console.log("D", locale, JSON.stringify(options), JSON.stringify(formatter.formatRange(a, b)),
              JSON.stringify(formatter.formatRangeToParts(a, b)));
}
