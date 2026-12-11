// @requires-icu
// NaN and the infinities keep their currency and sign parts: NaN has no
// sign (Node answers "$NaN" for -NaN too), and the digit field is the nan
// or infinity part rather than an integer.
const cases: [string, Intl.NumberFormatOptions, number][] = [
  ["currency NaN", { style: "currency", currency: "USD" }, NaN],
  ["currency -NaN", { style: "currency", currency: "USD" }, -NaN],
  ["currency infinity", { style: "currency", currency: "USD" }, Infinity],
  ["currency -infinity", { style: "currency", currency: "USD" }, -Infinity],
  ["percent infinity", { style: "percent" }, Infinity],
  ["plain infinity", {}, Infinity],
  ["plain NaN", {}, NaN],
];
for (const [name, options, value] of cases) {
  const formatter = new Intl.NumberFormat("en-US", options);
  console.log(name, JSON.stringify(formatter.format(value)), JSON.stringify(formatter.formatToParts(value)));
}
