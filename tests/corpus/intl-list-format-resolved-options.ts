// @requires-icu
// resolvedOptions() reports the settings the constructor resolved, in
// ECMA-402's order: the negotiated locale, then the type and style it
// defaulted or read.
function show(name: string, format: Intl.ListFormat): void {
  const resolved = format.resolvedOptions();
  console.log(name, JSON.stringify(resolved), resolved.locale, resolved.type, resolved.style);
}
show("default", new Intl.ListFormat());
show("lower", new Intl.ListFormat("en-us"));
show("region", new Intl.ListFormat("fr-CA"));
show("script", new Intl.ListFormat("zh-TW"));
show("extension", new Intl.ListFormat("en-US-u-nu-thai"));
show("unsupported", new Intl.ListFormat("zz-ZZ"));
show("likely", new Intl.ListFormat("sr-ME"));
show("truncated", new Intl.ListFormat("en-RU"));
show("alias", new Intl.ListFormat("sh"));
show("unknown-region", new Intl.ListFormat("en-ZZ"));
show("unlisted", new Intl.ListFormat("hak"));
show("conjunction", new Intl.ListFormat("en", { type: "conjunction", style: "long" }));
show("disjunction", new Intl.ListFormat("de", { type: "disjunction" }));
show("unit", new Intl.ListFormat("en", { type: "unit", style: "narrow" }));
show("short", new Intl.ListFormat("en", { style: "short" }));
show("lookup", new Intl.ListFormat("en-US", { localeMatcher: "lookup" }));
const options: Intl.ListFormatOptions = { type: "disjunction", style: "short" };
const locale = "d" + "e";
show("computed", new Intl.ListFormat(locale, options));
console.log("keys", Object.keys(new Intl.ListFormat("en").resolvedOptions()).join("/"));
