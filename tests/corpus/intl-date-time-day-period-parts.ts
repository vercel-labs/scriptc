// @requires-icu
// A formatter built with the dayPeriod option reports the flexible day
// period as its own part, after the hour and the literal between them.
const d = Date.UTC(2024, 0, 2, 15, 4, 5);
for (const dayPeriod of ["long", "short", "narrow"] as const) {
  const formatter = new Intl.DateTimeFormat("en-US", { hour: "numeric", dayPeriod, timeZone: "UTC" });
  console.log(dayPeriod, JSON.stringify(formatter.format(d)), JSON.stringify(formatter.formatToParts(d)));
}
