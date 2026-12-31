// @requires-icu
// @env: LC_ALL=ca_ES.UTF-8@valencia
// The default locale's reported tag keeps what ICU's locale carries: the
// VALENCIA variant Node reports, not the bare ca-ES.
console.log("NF", new Intl.NumberFormat().resolvedOptions().locale);
console.log("LF", new Intl.ListFormat().resolvedOptions().locale);
console.log("SE", new Intl.Segmenter(undefined, { granularity: "word" }).resolvedOptions().locale);
console.log("SE-grapheme", new Intl.Segmenter().resolvedOptions().locale);
