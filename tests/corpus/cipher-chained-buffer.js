// A JavaScript update() call whose arguments are a string and a loop's
// string-literal union types as an intersection; the Buffer answer must
// still carry its own toString lowering, so the digits match Node's.
import crypto from "node:crypto";

const key = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
const iv = Buffer.from("f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff", "hex");

for (const encoding of ["utf8", "hex", "base64", "latin1"]) {
  const input = encoding === "hex" ? "48656c6c6f" : encoding === "base64" ? "SGVsbG8_" : "Héllo";
  const cipher = crypto.createCipheriv("aes-128-ctr", key, iv);
  console.log("chained", encoding, cipher.update(input, encoding).toString("hex"));
}
