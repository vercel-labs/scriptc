// Buffer.from(text, "hex" | "base64" | "base64url") reads the source one
// UTF-16 code unit at a time, and a unit above 0xFF is never a digit: Node
// does not keep its low byte. "0İ0" (U+0130's low byte is '0') must decode
// hex to nothing and base64 to the two ASCII '0' digits only, and a lone
// surrogate or astral pair contributes no digits either. Padding, whitespace
// and invalid characters still behave the way they do around ASCII text.

const texts = [
  "ŁŁ",
  "Ĵı",
  "YQ😀Yg",
  "aébc",
  "你好",
  "0aİ0b",
  "0İ0",
  "İ",
  "0İ",
  "İ0",
  "AAİBB",
  "İAA",
  "AAİ",
  "0ÿ0",
  "ÿ0ÿ",
  "0\u007f0",
  "0\u00800",
  "0ÿ0",
  "0Ā0",
  "YQ́Yg",
  "ĀYQ",
  "YQĀ",
  "YQ==İYg==",
  "YQ=İ=Yg",
  " İ YQ == ",
  "aGVsbG8=İ",
  "aGVİsbG8=",
  "aGV\tsbG8=",
  "0aİ0",
  "İ0a",
  "0İa0",
  "\u{1F600}YQ",
  "YQ\u{1F600}Yg\u{10000}",
  "\ud800YQ",
  "YQ\udc00Yg",
  "İİİİİİİİ",
  "😀😀😀😀YQ",
  "",
];

for (const text of texts) {
  console.log(
    JSON.stringify(text),
    Buffer.from(text, "base64").toString("hex"),
    Buffer.from(text, "base64url").toString("hex"),
    Buffer.from(text, "hex").toString("hex"),
    Buffer.byteLength(text, "base64"),
    Buffer.byteLength(text, "base64url"),
    Buffer.byteLength(text, "hex"),
  );
}

// Long text keeps the fast path's eight-character groups across a character
// that contributes no digits: the decoded length is the digits' own.
const longBase64 = "aGVsbG8".repeat(2000) + "İ" + "YWJjZGVm".repeat(2000);
const longDecoded = Buffer.from(longBase64, "base64");
console.log(
  "long base64",
  longDecoded.length,
  longDecoded.toString("hex").slice(0, 24),
  longDecoded.toString("hex").slice(-24),
  Buffer.byteLength(longBase64, "base64"),
);
const longHex = "0a".repeat(20000) + "İ" + "ff".repeat(20000);
const longHexDecoded = Buffer.from(longHex, "hex");
console.log(
  "long hex",
  longHexDecoded.length,
  longHexDecoded.toString("hex").slice(0, 24),
  longHexDecoded.toString("hex").slice(-24),
  Buffer.byteLength(longHex, "hex"),
);

// One non-ASCII or astral character at every offset of a valid base64 block
// exercises the decoder's eight-character fast path and the partial groups
// that follow it: the character contributes no digits and no alignment.
const block = Buffer.from("0123456789abcdefghijklmnopqrstuv").toString("base64");
for (const bad of ["İ", "Ā", "é", "😀", "\ud800"]) {
  for (let at = 0; at <= 12; at++) {
    const text = block.slice(0, at) + bad + block.slice(at);
    console.log(
      at,
      JSON.stringify(bad),
      Buffer.from(text, "base64").toString("hex").length,
      Buffer.from(text, "base64").toString("hex"),
      Buffer.from(text, "base64url").toString("hex"),
    );
  }
}

// Hex stops at the first unit that is not a digit, wherever the non-ASCII
// character falls between two digits of a pair.
for (const bad of ["İ", "Ā", "é", "😀"]) {
  for (let at = 0; at <= 6; at++) {
    const text = "0a1b2c".slice(0, at) + bad + "0a1b2c".slice(at);
    console.log(at, JSON.stringify(bad), Buffer.from(text, "hex").toString("hex"));
  }
}

// The decoded bytes are ordinary data: writing a string decoded from encoded
// text re-reads it the same way.
const sink = Buffer.alloc(8, 0xaa);
for (const text of ["YQİYg==", "0aİ0b", "ŁŁ"]) {
  for (const enc of ["base64", "hex"] as BufferEncoding[]) {
    const target = Buffer.alloc(8, 0xaa);
    const written = target.write(text, enc);
    console.log("write", JSON.stringify(text), enc, written, target.toString("hex"));
  }
}
sink.fill("YQİYg", "base64");
console.log("fill", sink.toString("hex"));
