// A JavaScript call with an empty-string output encoding: Node answers a
// Buffer for update() and final(), not the string the declared overload
// would suggest.
import { createCipheriv } from "node:crypto";

const key = Buffer.alloc(16, 1);
const iv = Buffer.alloc(16, 2);

function show(label, value) {
  console.log(
    label,
    Buffer.isBuffer(value) ? "buffer" : typeof value,
    Buffer.isBuffer(value) ? value.length : JSON.stringify(value),
  );
}

const cipher = createCipheriv("aes-128-ctr", key, iv);
show("update empty", cipher.update("abc", "utf8", ""));
show("final empty", cipher.final(""));
