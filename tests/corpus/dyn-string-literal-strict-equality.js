// Strict equality of an untyped value against a string literal: the literal
// side compares inline (kind, length, bytes), and every other kind is unequal.

function same(v) {
  return [
    v === "",
    v === "<",
    v === "ab",
    v === "abcdefg",
    v === "abcdefgh",
    v === "abcdefghi",
    v === "é",
    v === "日本",
    v === "😀",
    v === "\uD800",
    v === "a-literal-that-is-longer-than-thirty-two-bytes!",
    "<" === v,
    v !== "<",
    "abcdefgh" !== v,
  ]
    .map((b) => (b ? 1 : 0))
    .join("");
}

const values = [
  "",
  "<",
  ">",
  "<<",
  "ab",
  "ba",
  "abcdefg",
  "abcdefgh",
  "abcdefgX",
  "abcdefghi",
  "abcdefghX",
  "é",
  "e",
  "日本",
  "日",
  "😀",
  "\uD83D" + "\uDE00",
  String.fromCharCode(0xd800),
  "\uD800",
  "a-literal-that-is-longer-than-thirty-two-bytes!",
  "a-literal-that-is-longer-than-thirty-two-bytes?",
  "<div>".charAt(0),
  ["a", "b"].join(""),
  0,
  1,
  NaN,
  true,
  false,
  null,
  undefined,
  {},
  ["<"],
  new String("<"),
  Symbol("<"),
  10n,
  () => "<",
];

for (let i = 0; i < values.length; i++) {
  const v = values[i];
  const label = typeof v === "string" ? JSON.stringify(v) : typeof v;
  console.log(String(i).padStart(2), label.padEnd(52), same(v));
}

// A scanner over characters read from an untyped string.
function scan(src) {
  let tags = 0,
    closes = 0,
    other = 0;
  for (let i = 0, n = src.length; i < n; i++) {
    const c = src[i];
    if (c === "<") tags++;
    else if (c === "/") closes++;
    else if (c !== " ") other++;
  }
  return [tags, closes, other];
}
console.log(scan("<a href=x>link</a> <b>é</b>").join(","));
