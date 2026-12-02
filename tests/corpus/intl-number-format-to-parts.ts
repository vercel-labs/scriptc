// @requires-icu
// NumberFormat.formatToParts reports the formatted text split into
// ECMA-402 part records; the values reassemble into format()'s text.
const values = [1234.5, -1234.5, 0.456, 0, 1, 999999.5];
const cases: [string, Intl.NumberFormatOptions][] = [
  ["en-US", {}],
  ["en-US", { style: "currency", currency: "USD" }],
  ["en-US", { style: "percent" }],
  ["en-US", { style: "unit", unit: "percent" }],
  ["en-US", { notation: "compact" }],
  ["de-DE", {}],
  ["de-DE", { style: "currency", currency: "EUR" }],
  ["fr-FR", { style: "unit", unit: "kilometer" }],
  ["ja-JP", { style: "currency", currency: "JPY" }],
  ["ar-EG", {}],
  ["hi-IN", { notation: "compact" }],
  ["ru-RU", { style: "currency", currency: "RUB" }],
  ["zh-CN", { style: "percent" }],
];
for (const [locale, options] of cases) {
  const formatter = new Intl.NumberFormat(locale, options);
  for (const value of values) {
    const parts = formatter.formatToParts(value);
    const joined = parts.map((part) => part.value).join("");
    console.log(locale, JSON.stringify(parts), JSON.stringify(joined), JSON.stringify(formatter.format(value)));
  }
}
