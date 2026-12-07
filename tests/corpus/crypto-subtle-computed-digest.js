// A constant computed-key read of a method the Node global-member table does
// not answer as a value falls through to the runtime object, so the extracted
// SubtleCrypto method is the working function and its call completes.
const digest = crypto.subtle["digest"];
console.log(typeof digest);
const data = new TextEncoder().encode("abc");
digest.call(crypto.subtle, "SHA-256", data).then((buf) => {
  const bytes = new Uint8Array(buf);
  console.log(bytes.length, bytes[0], bytes[31]);
});
