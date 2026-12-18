// The output-encoding argument decides update()/final()'s answer: no
// encoding, undefined, null and "buffer" answer a Buffer; another string
// answers a string. An `any` argument keeps Node's runtime answer.
import { createCipheriv } from "node:crypto";

const key = Buffer.alloc(16, 1);
const iv = Buffer.alloc(16, 2);

function show(label: string, value: Buffer | string): void {
  console.log(
    label,
    Buffer.isBuffer(value) ? "buffer" : typeof value,
    Buffer.isBuffer(value) ? value.length : value,
  );
}

const none = createCipheriv("aes-128-ctr", key, iv);
show("update none", none.update("abc", "utf8"));
show("final none", none.final());

const hex = createCipheriv("aes-128-ctr", key, iv);
show("update hex", hex.update("abc", "utf8", "hex"));
show("final hex", hex.final("hex"));

const anyBuffer: any = "buffer";
const anyEncoding = createCipheriv("aes-128-ctr", key, iv);
show("update any buffer", anyEncoding.update("abc", "utf8", anyBuffer));
show("final any buffer", anyEncoding.final(anyBuffer));

const noEncoding: any = undefined;
const explicit = createCipheriv("aes-128-ctr", key, iv);
show("update undefined", explicit.update("abc", "utf8", noEncoding));
show("final undefined", explicit.final(noEncoding));

const nullEncoding: any = null;
const nullFinal = createCipheriv("aes-128-ctr", key, iv);
show("final null", nullFinal.final(nullEncoding));
