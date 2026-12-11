// The labeled spelling of a readonly rest tuple.
const h: readonly [first: string, ...rest: string[]] = ["h"];
let d;
d = h[1];
console.log("labeled", d === undefined, d);
console.log("past", h[3] === undefined);
