// @requires-icu
// Intl.NumberFormat.supportedLocalesOf and Intl.DateTimeFormat.supportedLocalesOf
// answer the requested tags that ICU has data for, canonicalized and
// deduplicated, and raise Node's errors for a malformed tag, a null options
// object and an unknown localeMatcher. The list is a runtime value, so the
// reads run in the runtime.
const number = (tags?: any, options?: any): void => {
  console.log(JSON.stringify(Intl.NumberFormat.supportedLocalesOf(tags, options)));
};
const date = (tags?: any, options?: any): void => {
  console.log(JSON.stringify(Intl.DateTimeFormat.supportedLocalesOf(tags, options)));
};

number();
number(undefined);
number("de");
number("de-DE");
number("xx");
number(42);
number({});
number([]);

number(["en-US", "de-DE", "xx", "zz-ZZ", "fr"]);
number(["EN-us", "de-de", "sr-latn-rs", "zh-hant-tw"]);
number(["iw", "in", "ji", "mo", "tl", "en-BU", "en-DD", "en-SU"]);
number(["de", "DE", "de-DE", "de-de"]);
number(["en-RU", "sr-ME", "es-419", "und", "hak", "tlh", "en-GB"]);
number(["de-DE-u-co-phonebk", "en-u-nu-arab", "ja-JP-u-ca-japanese"]);
number(["en-u-nu-arab", "en-u-nu-Arab"]);
number({ 0: "de", 1: "xx", 2: "en", length: 2 });

const listed = Intl.NumberFormat.supportedLocalesOf(["de", "xx", "en-GB"]);
console.log(Array.isArray(listed), listed.length, listed.join("|"), listed[0]);
const held: string[] = ["fr-CA", "zz"];
console.log(JSON.stringify(Intl.NumberFormat.supportedLocalesOf(held)));
console.log(JSON.stringify(Intl.NumberFormat.supportedLocalesOf(held, { localeMatcher: "lookup" })));
console.log(
  JSON.stringify(Intl.NumberFormat.supportedLocalesOf(held, { localeMatcher: "best fit" })),
);
number(held, 5);

date(["de-de", "xx", "en-us"]);
date(["EN-us", "iw", "en-BU"]);
date("de");
date();

const failed = (label: string, run: () => unknown): void => {
  try {
    console.log(label, JSON.stringify(run()));
  } catch (error) {
    console.log(label, (error as Error).name, (error as Error).message);
  }
};
failed("null", () => number(null));
failed("private use", () => number(["x-private"]));
failed("four letters", () => number(["abcd"]));
failed("empty tag", () => number([""]));
failed("undefined element", () => number([undefined]));
failed("number element", () => number([42]));
failed("null options", () => number("de", null));
failed("bad matcher", () => number("de", { localeMatcher: "bogus" }));
failed("date bad matcher", () => date("de", { localeMatcher: "bogus" }));
failed("tag before matcher", () => number("x-private", { localeMatcher: "bogus" }));

const reads: string[] = [];
console.log(
  JSON.stringify(
    Intl.NumberFormat.supportedLocalesOf(
      {
        get length() {
          reads.push("length");
          return 1;
        },
        0: "de",
      } as any,
      {
        get localeMatcher(): "lookup" {
          reads.push("localeMatcher");
          return "lookup";
        },
      },
    ),
  ),
  reads.join(","),
);
