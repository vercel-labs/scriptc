// The lib types the search of replace and replaceAll as string | RegExp.
// A parameter of exactly that union keeps both protocols possible, so the
// runtime value chooses regex or string search.
function replace(search: RegExp | string, text: string): string {
  return text.replace(search, "x");
}
function replaceAll(search: RegExp | string, text: string): string {
  return text.replaceAll(search, "x");
}
console.log(replace("a", "abcabc"));
console.log(replace(/b/, "abcabc"));
console.log(replaceAll("a", "abcabc"));
console.log(replaceAll(/a/g, "abcabc"));
console.log("done");
