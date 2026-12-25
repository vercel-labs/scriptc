// @requires-icu
// resolvedOptions().locale names the tag Node reports — the requested
// subtags the matcher kept, never a maximized tag or an unmatched variant —
// for every formatter that answers a resolved locale: NumberFormat, which
// also reports the numbering system the tag kept, ListFormat and Segmenter.
function row(tag: string): void {
  console.log(
    tag,
    new Intl.NumberFormat(tag).resolvedOptions().locale,
    new Intl.ListFormat(tag).resolvedOptions().locale,
    new Intl.Segmenter(tag).resolvedOptions().locale,
  );
}
for (const tag of [
  "zh-TW",
  "sr-ME",
  "en-RU",
  "sr-Latn",
  "en-US-posix",
  "en-US-posix-u-nu-thai",
  "zh-TW-pinyin",
  "sr-ME-ijekavsk",
  "de-DE-1901",
]) {
  row(tag);
}
console.log(
  "default",
  new Intl.NumberFormat().resolvedOptions().locale,
  new Intl.ListFormat().resolvedOptions().locale,
  new Intl.Segmenter().resolvedOptions().locale,
);
