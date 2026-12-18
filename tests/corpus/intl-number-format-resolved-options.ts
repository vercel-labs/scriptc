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
