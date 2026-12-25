// A String.raw substitution stringifies through the ToString path `String(x)`
// and `${x}` take, so the record shapes that path cannot convert are refused
// rather than spelled "[object Object]": Node joins a tuple's elements and
// calls a record's own toString method.
const pair: [string, number] = ["a", 1];
console.log(String.raw({ raw: ["<", ">"] }, pair));

const tagged = { id: 1, toString(): string { return "tagged"; } };
console.log(String.raw({ raw: ["[", "]"] }, tagged));
