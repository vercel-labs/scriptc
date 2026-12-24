// @requires-icu
// resolvedOptions().locale names the tag Node reports — the requested
// subtags the matcher kept, never a maximized tag — for both formatters
// that answer a resolved locale.
for (const tag of ["zh-TW", "sr-ME", "en-RU", "sr-Latn"]) {
  console.log(
    tag,
    new Intl.NumberFormat(tag).resolvedOptions().locale,
    new Intl.ListFormat(tag).resolvedOptions().locale,
  );
}
console.log(
  "default",
  new Intl.NumberFormat().resolvedOptions().locale,
  new Intl.ListFormat().resolvedOptions().locale,
);
