// @requires-icu
function attempt(label: string, run: () => string): void {
  try {
    console.log(label, run());
  } catch (e) {
    const error = e as Error & { code?: string };
    console.log(label, "throws", error.name, error.code ?? "", error.message);
  }
}

attempt("default", () => JSON.stringify(new Intl.Segmenter().resolvedOptions()));
attempt("keys", () => Object.keys(new Intl.Segmenter("en-US", { granularity: "sentence" }).resolvedOptions()).join("/"));
attempt("word", () => JSON.stringify(new Intl.Segmenter("en-US", { granularity: "word" }).resolvedOptions()));
attempt("lower", () => JSON.stringify(new Intl.Segmenter("en-us").resolvedOptions()));
attempt("fr-CA", () => JSON.stringify(new Intl.Segmenter("fr-CA").resolvedOptions()));
attempt("list", () => JSON.stringify(new Intl.Segmenter(["zz-ZZ", "de-AT"]).resolvedOptions()));
attempt("extension", () => JSON.stringify(new Intl.Segmenter("en-US-u-ca-gregory").resolvedOptions()));
attempt("unsupported", () => JSON.stringify(new Intl.Segmenter("zz-ZZ").resolvedOptions()));
attempt("lookup", () => JSON.stringify(new Intl.Segmenter("zh-TW", { localeMatcher: "lookup" }).resolvedOptions()));
attempt("badmatcher", () => JSON.stringify(new Intl.Segmenter("en", JSON.parse('{"localeMatcher":"wat"}')).resolvedOptions()));
attempt("badgranularity", () => JSON.stringify(new Intl.Segmenter("en", JSON.parse('{"granularity":"char"}')).resolvedOptions()));
attempt("numbergranularity", () => JSON.stringify(new Intl.Segmenter("en", JSON.parse('{"granularity":5}')).resolvedOptions()));
attempt("numberlocale", () => JSON.stringify(new Intl.Segmenter(JSON.parse("5")).resolvedOptions()));
attempt("nulllocale", () => JSON.stringify(new Intl.Segmenter(JSON.parse("null")).resolvedOptions()));
attempt("sr-ME", () => JSON.stringify(new Intl.Segmenter("sr-ME").resolvedOptions()));
attempt("es-419", () => JSON.stringify(new Intl.Segmenter("es-419").resolvedOptions()));
attempt("en-RU", () => JSON.stringify(new Intl.Segmenter("en-RU").resolvedOptions()));
attempt("hak", () => JSON.stringify(new Intl.Segmenter("hak").resolvedOptions()));
attempt("badtag", () => JSON.stringify(new Intl.Segmenter("abcd").resolvedOptions()));
attempt("typed-list", () => {
  const tags: string[] = ["de"];
  return new Intl.Segmenter(tags).resolvedOptions().locale;
});
function localeOf(tags: string[]): string {
  return new Intl.Segmenter(tags).resolvedOptions().locale;
}
attempt("typed-param", () => localeOf(["fr"]));
attempt("typed-loop", () => {
  const groups: string[][] = [["de"], ["fr"]];
  const seen: string[] = [];
  for (const group of groups) seen.push(new Intl.Segmenter(group).resolvedOptions().locale);
  return seen.join("/");
});
attempt("typed-object", () => new Intl.Segmenter([{ toString: () => "de" }] as any).resolvedOptions().locale);
attempt("typed-number", () => new Intl.Segmenter([1] as any).resolvedOptions().locale);

const sentence = new Intl.Segmenter("en", { granularity: "sentence" });
const text = "Hello there. How are you? Fine! Next line\n\nNew para.";
console.log(
  "sentences",
  JSON.stringify([...sentence.segment(text)].map((part) => [part.segment, part.index, part.input === text])),
);
const word = new Intl.Segmenter("en", { granularity: "word" });
console.log(
  "words",
  JSON.stringify([...word.segment("Hi, world!")].map((part) => [part.segment, part.index, part.isWordLike, Object.keys(part).join("/")])),
);
const grapheme = new Intl.Segmenter("en");
console.log(
  "graphemes",
  JSON.stringify([...grapheme.segment("a\u0301b")].map((part) => [part.segment, part.index, Object.keys(part).join("/")])),
);
attempt("containing", () => JSON.stringify(word.segment("Hi all").containing(1)));
attempt("containing-oob", () => String(word.segment("Hi all").containing(99)));
attempt("containing-frac", () => JSON.stringify(word.segment("Hi all").containing(1.9)));
attempt("segment-number", () => [...word.segment(JSON.parse("1234"))].map((part) => part.segment).join("/"));

attempt("lengths", () =>
  [word.segment.length, word.resolvedOptions.length, word.segment("a").containing.length].join("/"),
);
attempt("resolved-locale", () => {
  const options = word.resolvedOptions();
  return `${options.locale}/${options.granularity}`;
});
const plain = new Intl.Segmenter();
attempt("cross-brand", () => [...word.segment.call(plain, "hi there")].map((part) => part.segment).join("/"));
attempt("cross-brand-ro", () => word.resolvedOptions.call(plain).granularity);
attempt("suffix-cross", () => {
  const containing: (this: unknown, index?: number) => unknown = word.segment("hey").containing!;
  return String(
    containing.call(new Intl.Segmenter("de", { granularity: "word" }) as unknown as Intl.Segments, 1),
  );
});
attempt("suffix-object", () => {
  const segment = word.segment;
  return segment.call({} as unknown as Intl.Segmenter, "x").toString();
});
attempt("entry-undefined", () => JSON.stringify(new Intl.Segmenter(JSON.parse("[null]")).resolvedOptions()));
attempt("entry-number", () => JSON.stringify(new Intl.Segmenter(JSON.parse("[1]")).resolvedOptions()));
attempt("both-invalid", () =>
  JSON.stringify(new Intl.Segmenter("en", JSON.parse('{"granularity":"char","localeMatcher":"wat"}')).resolvedOptions()),
);
let coercions = 0;
const coercible = {
  toString() {
    coercions++;
    return "de";
  },
};
attempt("coerce-once", () => JSON.stringify(new Intl.Segmenter([coercible as unknown as string]).resolvedOptions()));
console.log("coercions", coercions);

const stored = word.segment;
attempt("stored-bare", () => stored("abc").toString());
attempt("stored-call", () => [...stored.call(word, "abc")].map((part) => part.segment).join("/"));
const containing = word.segment("Hi all").containing;
attempt("stored-containing-bare", () => String(containing(1)));
attempt("stored-containing-call", () => JSON.stringify(containing.call(word.segment("Hi all"), 1)));
attempt("segment-on-segments", () => word.segment.call(word.segment("a") as unknown as Intl.Segmenter, "b").toString());
