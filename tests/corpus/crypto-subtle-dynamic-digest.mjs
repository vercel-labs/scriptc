// The dynamic SubtleCrypto digest entry (a computed method value called on
// the SubtleCrypto object) answers SHA-1/SHA-2 digests, algorithm objects and
// Node's errors for unsupported algorithms and bad arguments.
const data = new TextEncoder().encode("scriptc dynamic digest");
const hex = (buffer) => Buffer.from(buffer).toString("hex");
const s = crypto.subtle;
const digest = crypto.subtle["digest"];

console.log("method", typeof digest, digest.name, digest.length);
for (const algorithm of ["SHA-1", "SHA-256", "SHA-384", "SHA-512", "sha-512"]) {
  const out = await digest.call(s, algorithm, data);
  console.log(algorithm, out.byteLength, hex(out));
}
for (const algorithm of [{ name: "SHA-384" }, { name: "SHA-512", extra: true }, { name: "sha-1" }]) {
  const out = await digest.call(s, algorithm, data);
  console.log(JSON.stringify(algorithm), out.byteLength, hex(out));
}
console.log(
  "sources",
  hex(await digest.call(s, "SHA-512", data.buffer)),
  hex(await digest.call(s, "SHA-384", new DataView(data.buffer))),
  hex(await digest.call(s, "SHA-256", new Uint16Array([1, 2, 3]))),
  hex(await digest.call(s, "SHA-1", Buffer.from(data))),
);

async function attempt(label, run) {
  try {
    const result = await run();
    console.log(label, "resolved", result.byteLength);
  } catch (e) {
    console.log(label, e.constructor.name, e.name, e.code, e.message);
  }
}
await attempt("unknown", () => digest.call(s, "MD5", data));
await attempt("missing name", () => digest.call(s, {}, data));
await attempt("one argument", () => digest.call(s, "SHA-512"));
await attempt("no arguments", () => digest.call(s));
await attempt("bad data", () => digest.call(s, "SHA-512", "abc"));
await attempt("null data", () => digest.call(s, "SHA-512", null));
await attempt("unknown and bad data", () => digest.call(s, "MD5", "abc"));
