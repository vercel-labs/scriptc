// Detached SubtleCrypto key methods read from a dynamic subtle object run their real WebCrypto implementations and reject with Node's errors.
// @normalize-pid
const s = /** @type {any} */ (globalThis.crypto.subtle);
const raw = new Uint8Array(16).fill(7);

for (const name of ["importKey", "generateKey", "exportKey", "getPublicKey"]) {
  const value = s[name];
  console.log("value", name, typeof value, value.name, value.length);
}

const hmac = await s["importKey"]("raw", raw, { name: "HMAC", hash: "SHA-256" }, true, ["sign"]);
console.log(
  "imported",
  hmac.type,
  hmac.extractable,
  hmac.algorithm.name,
  hmac.algorithm.hash.name,
  hmac.usages.join(","),
);
const exportedRaw = new Uint8Array(await s["exportKey"]("raw", hmac));
console.log("exported raw", exportedRaw.length, Buffer.from(exportedRaw).toString("hex"));
const exportedJwk = await s["exportKey"]("jwk", hmac);
console.log("exported jwk", JSON.stringify(exportedJwk));

const aes = await s["generateKey"]({ name: "AES-GCM", length: 128 }, true, ["encrypt"]);
console.log(
  "generated",
  aes.type,
  aes.extractable,
  aes.algorithm.name,
  aes.algorithm.length,
  aes.usages.join(","),
);
console.log("generated raw", (await s["exportKey"]("raw", aes)).byteLength);

const extractedExport = s["exportKey"];
console.log(
  "extracted export",
  Buffer.from(new Uint8Array(await extractedExport.call(s, "raw", hmac))).toString("hex"),
);

const ecdsaPrivate = {
  kty: "EC",
  crv: "P-256",
  x: "EOqDlhcTYVchChRDUHhnn_qDeDaLUbUdyrTTwImASTM",
  y: "evKit-VCLHUMj9s9NRX8dPOgweWQlm-35U0ACQajuzY",
  d: "iK8e568E3TXpqdE29i-ibynUFtoA6Yj1cQ4oKqqFaDU",
};
const privateKey = await s["importKey"](
  "jwk",
  ecdsaPrivate,
  { name: "ECDSA", namedCurve: "P-256" },
  true,
  ["sign"],
);
const publicKey = await s["getPublicKey"](privateKey, ["verify"]);
console.log(
  "public",
  publicKey.type,
  publicKey.extractable,
  publicKey.usages.join(","),
  publicKey.algorithm.name,
  publicKey.algorithm.namedCurve,
);
console.log(
  "public raw",
  Buffer.from(new Uint8Array(await s["exportKey"]("raw", publicKey))).toString("hex"),
);

async function attempt(label, run) {
  try {
    const value = await run();
    console.log(label, "resolved", value?.constructor?.name);
  } catch (e) {
    console.log(label, e.constructor.name, e.name, e.code, e.message);
  }
}

await attempt("import missing", () => s["importKey"]("bogus"));
await attempt("generate missing", () => s["generateKey"]());
await attempt("export bad key", () => s["exportKey"]("raw", {}));
await attempt("public missing", () => s["getPublicKey"]());
await attempt("import unknown alg", () => s["importKey"]("raw", raw, { name: "NOPE" }, false, ["sign"]));
