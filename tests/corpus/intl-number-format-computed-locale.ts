// @requires-icu
// A locale the program computes — `new Intl.NumberFormat(locale, options)`
// with `locale` a variable, the UI SDK's shape — builds the same formatter
// as a literal tag; undefined means the default locale.
function make(locale: string): Intl.NumberFormat {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
}
const locale = "en" + "-" + "US";
const english = make(locale);
console.log(english.format(1234.5), english.resolvedOptions().locale);
console.log(make("de-DE").format(1234.5));
function withOptions(locale: string, options: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(locale, options).format(1234.5);
}
const options = { maximumFractionDigits: 1 };
console.log(withOptions("en-US", options), withOptions("fr-FR", options));
