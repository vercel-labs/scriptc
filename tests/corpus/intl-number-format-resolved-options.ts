// @requires-icu
// resolvedOptions reports the settings the formatter was built with, in
// ECMA-402's order and with its defaults: the values the constructor
// resolved, not a second guess from the formatter's output.
function show(name: string, format: Intl.NumberFormat): void {
  console.log(name, JSON.stringify(format.resolvedOptions()));
}
show("default", new Intl.NumberFormat("en-US"));
show("fraction", new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }));
show("minimum", new Intl.NumberFormat("en-US", { minimumFractionDigits: 2 }));
show("significant", new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 }));
show("percent", new Intl.NumberFormat("en-US", { style: "percent" }));
show("currency", new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }));
show("unit", new Intl.NumberFormat("en-US", { style: "unit", unit: "meter" }));
show("compact", new Intl.NumberFormat("en-US", { notation: "compact" }));
show("grouping", new Intl.NumberFormat("en-US", { useGrouping: false }));
show("numbering", new Intl.NumberFormat("en-US", { numberingSystem: "arab" }));
console.log(
  "digits",
  new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).resolvedOptions()
    .maximumFractionDigits,
);

// The reported locale drops the extensions the formatter ignores and a
// numbering system an option replaced; the digits follow the resolved one.
const locales: [string, Intl.NumberFormatOptions | undefined][] = [
  ["en-US-u-nu-arab", undefined],
  ["en-US-u-nu-arab", { numberingSystem: "latn" }],
  ["en-US-u-nu-arab", { numberingSystem: "arab" }],
  ["en-US-u-nu-arab", { numberingSystem: "zzzz" }],
  ["en-US-u-nu-arab", { numberingSystem: "arabext" }],
  ["en-US-u-ca-japanese-nu-arab", undefined],
  ["en-US-u-ca-japanese", undefined],
  ["en-US-u-foo-bar", undefined],
  ["en-US-u-nu-zzzz", undefined],
  ["en-US-u-kn-true-nu-arab", undefined],
  ["en-US-x-private", undefined],
  ["EN-us-u-NU-arab", undefined],
  ["ar-EG", undefined],
  ["ar-EG-u-nu-latn", undefined],
  ["de-DE-u-nu-arab", { numberingSystem: "latn" }],
];
for (const [locale, options] of locales) {
  const formatter = new Intl.NumberFormat(locale, options);
  const resolved = formatter.resolvedOptions();
  console.log("locale", locale, JSON.stringify(options ?? null), resolved.locale,
              resolved.numberingSystem, JSON.stringify(formatter.format(1234.5)));
}
