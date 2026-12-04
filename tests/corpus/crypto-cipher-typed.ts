// The typed Cipheriv/Decipheriv methods: GCM encryption with AAD and the
// authentication tag round-trips, CBC string encodings and setAutoPadding
// match Node's byte counts and hex, and the methods answer the receiver for
// chaining.
import { createCipheriv, createDecipheriv } from "node:crypto";

const key = Buffer.alloc(32, 7);
const iv = Buffer.alloc(12, 3);
const cipher = createCipheriv("aes-256-gcm", key, iv);
cipher.setAAD(Buffer.from("aad")).setAutoPadding(true);
const ciphertext = Buffer.concat([cipher.update(Buffer.from("hello world")), cipher.final()]);
const tag = cipher.getAuthTag();
console.log("gcm", ciphertext.toString("hex"), tag.toString("hex"));

const decipher = createDecipheriv("aes-256-gcm", key, iv);
decipher.setAAD(Buffer.from("aad"));
decipher.setAuthTag(tag);
console.log("gcm open", Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString());

const cbc = createCipheriv("aes-256-cbc", key, Buffer.alloc(16));
cbc.setAutoPadding(false);
console.log("cbc", cbc.update("0123456789abcdef", "utf8", "hex"), cbc.final("hex"));

const chunked = createCipheriv("aes-128-ctr", key.subarray(0, 16), Buffer.alloc(16));
const first = chunked.update("one");
const second = chunked.update("two");
console.log("ctr", Buffer.concat([first, second, chunked.final()]).toString("base64"));
