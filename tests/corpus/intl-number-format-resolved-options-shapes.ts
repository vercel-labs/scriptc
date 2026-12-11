// @requires-icu
// The resolved options of the NumberFormat shapes the UI SDK builds: plain
// decimals with minimum and maximum fraction digits, percent, unit and
// currency styles, compact and scientific notation, rounding increments, and
// a second locale. Each row prints the whole resolved record in property
// order and the formatted value, so the record and the text it describes are
// compared against Node together.
function show(
  name: string,
  locale: string | undefined,
  options: Intl.NumberFormatOptions,
  value: number,
): void {
  const format = new Intl.NumberFormat(locale, options);
  const resolved = format.resolvedOptions();
  console.log(name, JSON.stringify(resolved), format.format(value));
  console.log(
    name,
    resolved.style,
    resolved.locale,
    resolved.minimumFractionDigits,
    resolved.maximumFractionDigits,
  );
}

show("decimals", "en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 }, 1234.5678);
show("default-locale", undefined, { minimumFractionDigits: 1 }, 2.5);
show("de-decimals", "de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 2 }, 1234.5678);
show("percent", "en-US", { style: "percent" }, 0.1234);
show("percent-digits", "en-US", { style: "percent", minimumFractionDigits: 2 }, 0.1234);
show("unit", "en-US", { style: "unit", unit: "kilometer-per-hour", unitDisplay: "long" }, 12.5);
show("unit-narrow", "de-DE", { style: "unit", unit: "liter", unitDisplay: "narrow" }, 2);
show("currency", "en-US", { style: "currency", currency: "EUR", currencyDisplay: "code" }, 12.5);
show("accounting", "en-US", { style: "currency", currency: "USD", currencySign: "accounting" }, -12.5);
show("compact", "en-US", { notation: "compact" }, 1234567);
show("compact-long", "en-US", { notation: "compact", compactDisplay: "long" }, 1200000);
show("scientific", "en-US", { notation: "scientific", maximumSignificantDigits: 3 }, 12345);
show(
  "rounding",
  "en-US",
  {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    roundingIncrement: 5,
    roundingMode: "halfEven",
    trailingZeroDisplay: "stripIfInteger",
  },
  1.25,
);
show("grouping", "en-US", { useGrouping: false }, 12345.67);
show("significant", "en-US", { minimumSignificantDigits: 2, maximumSignificantDigits: 3 }, 12345);
show("extension", "en-u-nu-arab", {}, 1234.5);
