// Short strings built at run time (templates with numbers, joins, concatenation) read by .length and
// s[i] before and after their first count, mixed with short non-ASCII strings that must keep counting
// UTF-16 units: bounds, fractional and negative indexes, -0, and appends after a read.

function scan(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    out += c === "<" ? "&lt;" : c === "&" ? "&amp;" : c;
  }
  return out;
}

function probe(label, text) {
  const reads = [text[0], text[text.length - 1], text[text.length], text[-1], text[1.5], text[-0]];
  console.log(label, text.length, JSON.stringify(reads), JSON.stringify(scan(text)));
}

const values = [];
for (let n = 0; n < 6; n++) {
  values.push(`row-${n}`);
  values.push(["a", String(n * 37), "<b>"].join("&"));
  values.push(`é${n}`);
  values.push(`${n}😀${n}`);
  values.push("x".repeat(n * 13) + n);
}
values.push(["\ud800", "1"].join(""));
values.push(`${"\udc00"}${7}`);
values.push("q".repeat(64));
values.push("q".repeat(63) + "é");
values.push("q".repeat(65));

for (const value of values) probe(typeof value, value);

// The same string read again after its first count, then grown in place by appends.
let grown = `id-${41 + 1}`;
for (let round = 0; round < 4; round++) {
  console.log(grown.length, grown[grown.length - 1], grown[0]);
  grown += round === 2 ? "ü" : `${round}`;
}
console.log(grown.length, JSON.stringify(scan(grown)), grown[grown.length - 1]);

// Every index of a counted string, one past its end, and the same string behind a non-ASCII lead.
const keyed = [`k${123}`, "z"].join("");
console.log(keyed.length, keyed[2], Object.keys(keyed).join(","));
const chars = [];
for (const value of [keyed, `ñ${keyed}`]) {
  for (let i = 0; i <= value.length; i++) chars.push(value[i] === undefined ? "-" : value[i]);
}
console.log(chars.join(""));
