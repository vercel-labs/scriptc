// A destructuring target in a for-of head assigns the existing bindings
// once per pass, like the equivalent destructuring assignment.
let a: number, b: number;
for ([a, b] of [[1, 2], [3, 4]]) console.log("array", a, b);

let name: string, age: number;
for ({ name, age } of [
  { name: "ann", age: 30 },
  { name: "bo", age: 40 },
])
  console.log("object", name, age);

const pair = { left: 0, right: 0 };
for ([pair.left, pair.right] of [[5, 6]]) console.log("members", pair.left, pair.right);
