// @requires-icu
// Scientific and engineering notation keep the exponent separator as its own
// part, so joining the part values reproduces format()'s text.
for (const notation of ["scientific", "engineering"] as const) {
  const formatter = new Intl.NumberFormat("en-US", { notation });
  for (const value of [1234, 0.00042, -98765]) {
    const parts = formatter.formatToParts(value);
    console.log(notation, value, JSON.stringify(formatter.format(value)), JSON.stringify(parts),
                JSON.stringify(parts.map((part) => part.value).join("")));
  }
  console.log(notation, "range", JSON.stringify(formatter.formatRange(1234, 56000)),
              JSON.stringify(formatter.formatRangeToParts(1234, 56000)));
}
