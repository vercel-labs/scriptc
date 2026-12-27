// A replacement whose value is checked-dynamic is a callback when it is
// callable and a template after ToString otherwise. Both a plain search and
// a regex search choose per call from the runtime value.
const count: any = 42;
const missing: any = undefined;
const empty: any = null;
const template: any = "<$&|$$>";
const object: any = { toString: () => "<o>" };
const callback: any = (match: string, offset: number) => `${match}@${offset}`;
const numeric: any = () => 7;
const missingResult: any = () => undefined;
const pattern: any = /a/g;
console.log("a-b-a".replace("a", count));
console.log("a-b-a".replaceAll("a", missing));
console.log("a-b-a".replace("a", empty));
console.log("a-b-a".replace("a", template));
console.log("a-b-a".replaceAll(pattern, object));
console.log("a-b-a".replaceAll("a", callback));
console.log("a-b-a".replace("a", callback));
console.log("a-b-a".replace(pattern, callback));
console.log("a-b-a".replaceAll(pattern, count));
console.log("a-b".replace("a", numeric));
console.log("a-b".replaceAll("a", missingResult));
console.log("abc".replace("", callback));
console.log("abc".replaceAll("", callback));
console.log("🍎a-🍎a".replaceAll("a", callback));
