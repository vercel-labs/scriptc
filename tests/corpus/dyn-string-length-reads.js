// `.length` on an untyped value that holds a string is the string's UTF-16
// unit count. The same read site also sees arrays, objects with their own
// `length`, and values without one, which must keep their own answers.

function len(v) {
  return v.length;
}

const parsed = JSON.parse(
  JSON.stringify(["", "a", "hello", "héllo", "日本語", "😀", "a😀b", "x".repeat(1000)]),
);
for (let i = 0; i < parsed.length; i++) {
  console.log(JSON.stringify(parsed[i]).slice(0, 12), len(parsed[i]));
}

const mixed = JSON.parse('["abc", [1, 2, 3, 4], {"length": 7}, {"other": 1}, 42, true, "tail😀"]');
for (const v of mixed) console.log(typeof v, String(len(v)));

console.log(len(new String("boxed")), len(function (a, b) {}), len([]));

// A scan bounded by the dynamic string's length, over ASCII and wide text.
function countChar(s, c) {
  let n = 0;
  for (let i = 0; i < s.length; i++) if (s[i] === c) n++;
  return n;
}
const doc = JSON.parse(JSON.stringify({ a: "a b c d e ", b: "é é😀 é", c: "" }));
console.log(countChar(doc.a, " "), countChar(doc.b, "é"), countChar(doc.c, "x"));

// A string built at run time, then read through an untyped binding.
let built = "";
for (let i = 0; i < 5; i++) built += i % 2 ? "ü" : "u";
const holder = { s: built };
console.log(len(holder.s), holder.s.length + 1);

let total = 0;
for (let r = 0; r < 100; r++) for (let i = 0; i < parsed.length; i++) total += parsed[i].length;
console.log(total);

try {
  len(null);
} catch (e) {
  console.log(e instanceof TypeError);
}
console.log(String(len(undefined === 1 ? "" : { length: undefined })));
