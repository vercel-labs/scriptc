// The authentication-tag methods belong to one direction: a Cipher has no
// setAuthTag and a Decipher has no getAuthTag, so those calls throw V8's
// "X is not a function" TypeError. A Decipher's setAuthTag on a non-AEAD
// cipher reaches the native state check instead.
import { createCipheriv, createDecipheriv } from "node:crypto";

const key = Buffer.alloc(16, 1);
const iv = Buffer.alloc(16, 2);

function attempt(label, run) {
  try {
    const result = run();
    console.log(label, "ok", Buffer.isBuffer(result) ? "buffer" : typeof result);
  } catch (error) {
    console.log(label, error.name, error.message);
  }
}

const cipher = createCipheriv("aes-128-gcm", key, Buffer.alloc(12, 3));
attempt("cipher setAuthTag", () => cipher.setAuthTag(Buffer.alloc(16)));
attempt("cbc cipher setAuthTag", () =>
  createCipheriv("aes-128-cbc", key, iv).setAuthTag(Buffer.alloc(16)),
);

const decipher = createDecipheriv("aes-128-gcm", key, Buffer.alloc(12, 3));
attempt("decipher getAuthTag", () => decipher.getAuthTag());
attempt("cbc decipher setAuthTag", () =>
  createDecipheriv("aes-128-cbc", key, iv).setAuthTag(Buffer.alloc(16)),
);
attempt("decipher setAuthTag", () => decipher.setAuthTag(Buffer.alloc(16)));
