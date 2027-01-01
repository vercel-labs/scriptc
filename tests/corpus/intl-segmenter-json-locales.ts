// @requires-icu
// Intl.Segmenter's locales argument as JSON.parse hands it over: an array and
// array-like objects whose elements sit on numeric keys with a length beside
// them. The constructor asks for each name before it reads it, as
// CanonicalizeLocaleList does, reads an element through the ordinary property
// get, and converts the length as a number: an object with no element selects
// the default locale, a numeric-string length counts, a getter that throws
// stops the construction with the program's own error, and a Proxy that
// answers `false` to `has` has its index never read.
const defaultLocale = new Intl.Segmenter().resolvedOptions().locale;

const shapes = [
  JSON.parse('["en-US"]'),
  JSON.parse('{"0":"en-US","length":1}'),
  JSON.parse('{"0":"en-US","1":"de","length":2}'),
];
for (let index = 0; index < shapes.length; index++) {
  const segmenter = new Intl.Segmenter(shapes[index], { granularity: "word" });
  const words: string[] = [];
  for (const part of segmenter.segment("one two three")) {
    if (part.isWordLike === true) words.push(part.segment);
  }
  console.log(index, segmenter.resolvedOptions().granularity, words.join("|"));
}

const cases: [string, any][] = [
  ["absent element", { length: 1 }],
  ["string length", { 0: "fr", length: "1" }],
  ["negative length", { 0: "fr", length: -1 }],
  ["explicit undefined", { 0: undefined, length: 1 }],
];
for (const [label, locales] of cases) {
  try {
    const segmenter = new Intl.Segmenter(locales, { granularity: "word" });
    const locale = segmenter.resolvedOptions().locale;
    console.log(label, locale === defaultLocale ? "default" : locale);
  } catch (error) {
    console.log(label, "caught", (error as Error).name, (error as Error).message);
  }
}

class ReadingLocales {
  readonly length = 1;
  get 0(): string {
    throw new Error("the locales element read failed");
  }
}

try {
  new Intl.Segmenter(new ReadingLocales() as any, { granularity: "word" });
  console.log("getter", "no error");
} catch (error) {
  console.log("getter", "caught", (error as Error).message);
}

const traps: string[] = [];
const hasless = new Proxy(
  { length: 1 },
  {
    get(target: any, key: string | symbol): any {
      traps.push(`get ${String(key)}`);
      return key === "length" ? 1 : "fr";
    },
    has(target: any, key: string | symbol): any {
      traps.push(`has ${String(key)}`);
      return false;
    },
  },
);
const proxied = new Intl.Segmenter(hasless as any, { granularity: "word" });
console.log("has trap", traps.join(","), proxied.resolvedOptions().locale === defaultLocale);

// A sparse array holds its length beyond its dense prefix: the element at
// index 2 counts and the holes before it are no elements.
const sparse: any[] = [];
sparse[2] = "fr";
const sparseLocale = new Intl.Segmenter(sparse, { granularity: "word" }).resolvedOptions().locale;
console.log("sparse array", sparse.length, sparseLocale);

// An index far past the prefix lives in the array's property table while its
// length still counts it.
const far: any[] = [];
far[1000005] = "fr";
const farLocale = new Intl.Segmenter(far, { granularity: "word" }).resolvedOptions().locale;
console.log("far sparse array", far.length, farLocale);
