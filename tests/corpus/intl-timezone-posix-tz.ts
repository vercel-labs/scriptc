// @requires-icu
// @env: TZ=EST5EDT
const winter = new Date(Date.UTC(2024, 0, 15, 12, 0, 0));
const summer = new Date(Date.UTC(2024, 6, 15, 12, 0, 0));
const styles = ["short", "long", "shortOffset", "longOffset", "shortGeneric", "longGeneric"] as const;
const locales = ["en-US", "de-DE", "fr-FR", "es-ES"];

const zoneName = (format: Intl.DateTimeFormat, date: Date): string =>
  format.formatToParts(date).filter((part) => part.type === "timeZoneName")[0]?.value ?? "";

for (const timeZone of ["EST5EDT", "est5edt", "CST6CDT", "MST7MDT", "PST8PDT", "America/New_York"]) {
  for (const locale of locales) {
    const line = styles.map((timeZoneName) =>
      zoneName(new Intl.DateTimeFormat(locale, { timeZone, timeZoneName }), winter),
    );
    console.log(timeZone, locale, JSON.stringify(line));
  }
  const hours = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", timeZoneName: "short" });
  console.log(timeZone, "hours", JSON.stringify([hours.format(winter), hours.format(summer)]));
}

for (const locale of locales) {
  const line = styles.map((timeZoneName) =>
    zoneName(new Intl.DateTimeFormat(locale, { timeZoneName }), winter),
  );
  console.log("default", locale, JSON.stringify(line));
}
const defaultHours = new Intl.DateTimeFormat("en-US", { hour: "numeric", timeZoneName: "short" });
console.log("default hours", JSON.stringify([defaultHours.format(winter), defaultHours.format(summer)]));
