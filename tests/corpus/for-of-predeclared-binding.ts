// A pre-declared let or var binding assigned by `for (x of xs)`: the loop
// assigns the existing binding once per pass, as Node does.
let number: number;
for (number of [1, 2, 3]) console.log("let", number);

var text: string;
for (text of ["a", "b"]) console.log("var", text);

// The binding is one shared slot, not a fresh per-iteration binding.
const seen: number[] = [];
let shared = 0;
for (shared of [4, 5]) seen.push(shared);
console.log("shared", shared, seen.join(","));

// Other iterables take the same path.
let char: string;
for (char of "hi") console.log("string", char);
let key: string;
for (key of new Map([["k", "v"]]).keys()) console.log("map", key);
let member: number;
for (member of new Set([7, 8])) console.log("set", member);
