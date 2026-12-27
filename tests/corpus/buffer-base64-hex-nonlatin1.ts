// Buffer.from(text, "hex" | "base64" | "base64url") reads the source one
// UTF-16 code unit at a time and keeps each unit's low byte, as the pinned
// Node 24.22.1 does: U+0130 contributes '0', "ŁŁ" contributes "AA", and an
// astral pair contributes the low bytes of both surrogates, one of them '='.
// A low byte that is not a digit stops hex and is skipped by base64, so
// padding, whitespace and invalid characters behave as they do around ASCII
// text. (Node 24.24 dropped the low byte and skips such units; the pin is the
// differential oracle.)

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
// whose low byte is a digit.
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
// that follow it: the character contributes its low byte, one byte of the
// stream, whatever that byte is.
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

// Hex reads pairs of low bytes: a non-digit byte stops it, wherever the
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
