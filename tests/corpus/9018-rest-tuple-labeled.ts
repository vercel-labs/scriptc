// The labeled spelling of the same rest tuple.
const h: [first: string, ...rest: string[]] = ["h"];
let d;
d = h[1];
console.log("labeled", d === undefined, d);
console.log("past", h[3] === undefined);
