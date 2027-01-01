// @requires-icu
// ListFormat.formatToParts reports the formatted text split into element and
// literal parts, and their values reassemble into format()'s text.
const lists: string[][] = [[], ["a"], ["a", "b"], ["alpha", "beta", "gamma"], ["", "b"], ["a", ""]];
const cases: [string, Intl.ListFormatOptions][] = [
  ["en", {}],
  ["en", { type: "disjunction" }],
  ["en", { type: "unit" }],
  ["en", { style: "short" }],
  ["en", { style: "narrow" }],
  ["de", {}],
  ["es", {}],
  ["fr", { type: "disjunction" }],
  ["ja", {}],
  ["ar", {}],
  ["ru", { style: "short" }],
  ["zh", { type: "unit" }],
  ["hi", { type: "disjunction" }],
  ["pt-BR", { type: "unit" }],
];
for (const [locale, options] of cases) {
  const formatter = new Intl.ListFormat(locale, options);
  for (const list of lists) {
    const parts = formatter.formatToParts(list);
    const joined = parts.map((part) => part.value).join("");
    console.log(locale, JSON.stringify(parts), JSON.stringify(joined), JSON.stringify(formatter.format(list)));
  }
}
console.log(JSON.stringify(new Intl.ListFormat("en").formatToParts(new Set(["x", "y"]))));
console.log(JSON.stringify(new Intl.ListFormat("en").formatToParts("ab")));
console.log(JSON.stringify(new Intl.ListFormat("en").formatToParts(["\ud800", "a"])));
console.log(JSON.stringify(new Intl.ListFormat("en").formatToParts(undefined as unknown as string[])));
try {
  new Intl.ListFormat("en").formatToParts(["a", 1 as unknown as string]);
} catch (error) {
  console.log((error as Error).name, (error as Error).message);
}
