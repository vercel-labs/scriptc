// A search value typed `RegExp | string` (String.prototype.replace's own
// declaration): the runtime value decides whether the regex or the literal
// string search runs. replaceAll follows the same dispatch, including the
// non-global regex arm's TypeError.
function replace(search: RegExp | string, text: string): string {
  return text.replace(search, "x");
}

function replaceAll(search: RegExp | string, text: string): string {
  return text.replaceAll(search, "x");
}

console.log(replace("a", "abcabc"));
console.log(replace(/b/, "abcabc"));
console.log(replaceAll("a", "abcabc"));
console.log(replaceAll(/b/g, "abcabc"));

// A replacement function receives the regex's match arguments or the plain
// search's (match, offset, subject) for the same union.
function replaceWith(search: RegExp | string, text: string): string {
  return text.replace(search, (match: string, offset: number) => `${match}@${offset}`);
}
console.log(replaceWith("a", "abcabc"));
console.log(replaceWith(/b/g, "abcabc"));

// replaceAll of a non-global regex throws Node's TypeError, catchable.
let caught = "no";
try {
  replaceAll(/b/, "abcabc");
  caught = "unreachable";
} catch (err) {
  caught = (err as Error).name;
}
console.log(caught);
