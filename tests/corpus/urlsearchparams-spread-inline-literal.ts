// An inline object-literal spread merges like any other spread, as
// JavaScript object spread does: later entries replace earlier ones, so a
// trusted key written after the spread wins. (The reverse order, a trusted
// key followed by a literal that names the same key, is rejected by the
// TypeScript checker itself: "'a' is specified more than once".)
console.log("literal then trusted", new URLSearchParams({ ...{ a: "evil" }, a: "trusted" }).toString());
console.log("nested literal", new URLSearchParams({ ...{ ...{ a: "evil" } }, a: "trusted" }).toString());
const key = "a";
console.log("computed literal", new URLSearchParams({ ...{ [key]: "evil" }, a: "trusted" }).toString());
const named = JSON.parse('{"b":"named"}') as { b?: string };
console.log("mixed", new URLSearchParams({ ...{ a: "evil" }, ...named, a: "trusted" }).toString());
