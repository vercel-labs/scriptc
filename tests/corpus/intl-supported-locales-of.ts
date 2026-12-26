// @requires-icu
// Intl.NumberFormat.supportedLocalesOf and Intl.DateTimeFormat.supportedLocalesOf
// answer the canonicalized, deduplicated tags the service's ICU data covers,
// and raise Node's errors for a malformed tag, a null options object and an
// unknown localeMatcher.
const number = (tags?: any, options?: any): string =>
  JSON.stringify(Intl.NumberFormat.supportedLocalesOf(tags, options));
const date = (tags?: any, options?: any): string =>
  JSON.stringify(Intl.DateTimeFormat.supportedLocalesOf(tags, options));

console.log(number(), number(undefined));
for (const value of ["de", "DE", "xx", 42, {}, []]) console.log(number(value));
for (const tags of [
  ["en-US", "de-DE", "xx", "zz-ZZ", "fr"],
  ["EN-us", "de-de", "sr-latn-rs", "zh-hant-tw", "en-RU", "sr-ME", "und", "hak", "en-GB", "de", "DE", "de-DE", "de-de"],
  ["iw", "in", "ji", "mo", "tl", "en-BU", "en-DD", "en-SU", "ars", "ars-SA"],
  ["de-DE-u-co-phonebk", "en-u-nu-arab", "ja-JP-u-ca-japanese"],
  ["hy-SU", "az-SU", "uk-SU", "en-SU", "sr-CS", "en-NT", "en-AN", "en-PC"],
  ["lag", "lkt", "mgo", "za", "nb", "nb-NO", "no"],
  { 0: "de", 1: "xx", 2: "en", length: 2 },
]) {
  console.log(number(tags));
}

const listed = Intl.NumberFormat.supportedLocalesOf(["de", "xx", "en-GB"]) as string[];
console.log(Array.isArray(listed), listed.length, listed.join("|"), listed[0]);
const held: string[] = ["fr-CA", "zz"];
console.log(number(held), number(held, { localeMatcher: "lookup" }), number(held, 5));
console.log(date(["de-de", "xx", "en-us"]), date(["EN-us", "iw", "en-BU"]), date("de"), date());
console.log(date(["lag", "lkt", "mgo", "za", "nb", "nb-NO", "no"]));

const failed = (label: string, run: () => string): void => {
  try {
    console.log(label, run());
  } catch (error) {
    const failure = error as Error;
    console.log(label, failure.name, failure.message);
  }
};
failed("null", () => number(null));
failed("null options", () => number("de", null));
failed("private use", () => number(["x-private"]));
failed("bad matcher", () => number("de", { localeMatcher: "bogus" }));
failed("date bad matcher", () => date("de", { localeMatcher: "bogus" }));
failed("tag before matcher", () => number("x-private", { localeMatcher: "bogus" }));
