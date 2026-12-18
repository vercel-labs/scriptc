// Repeated `+=` building: a text grown from a literal through lengths in
// the short-string cache, pieces of many sizes, and aliases that must keep
// their value when the other binding appends.

let out = "";
for (let i = 0; i < 40; i++) out += "ab";
console.log(out.length, out.slice(0, 6), out.slice(-4));

let shared = "xy";
const alias = shared;
shared += "z";
console.log(shared, alias, shared === alias);

let s = "";
for (let i = 0; i < 200; i++) s += i % 10 === 0 ? "longer-piece" : "x";
console.log(s.length, s.slice(0, 24), s.slice(-8));

const parts = [shared, s];
parts[1] += "!";
console.log(parts[0], parts[1].length, s.length);

let empty = "";
console.log(empty += "", empty.length);
let one = "a";
let twice = one + one;
console.log(one, twice);
