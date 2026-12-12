// @normalize-pid
// The TypeScript twin of crypto-webcrypto-mlkem.mjs: the ML-KEM WebCrypto
// surface from a typed source, with the records encapsulateBits and
// encapsulateKey answer named as webcrypto.EncapsulatedBits and
// webcrypto.EncapsulatedKey. Secrets and ciphertexts are random, so only
// their lengths and equalities are printed.
import * as crypto from "node:crypto";

const keyPair = await crypto.subtle.generateKey({ name: "ML-KEM-768" }, true, [
  "encapsulateBits",
  "decapsulateBits",
  "encapsulateKey",
  "decapsulateKey",
]);
const bits: crypto.webcrypto.EncapsulatedBits = await crypto.subtle.encapsulateBits(
  { name: "ML-KEM-768" },
  keyPair.publicKey,
);
console.log("bits", Object.keys(bits).sort().join(","), bits.ciphertext.byteLength, bits.sharedKey.byteLength);
const shared: ArrayBuffer = await crypto.subtle.decapsulateBits(
  { name: "ML-KEM-768" },
  keyPair.privateKey,
  bits.ciphertext,
);
console.log("shared", shared.byteLength, Buffer.from(shared).equals(Buffer.from(bits.sharedKey)));

const encapsulated: crypto.webcrypto.EncapsulatedKey = await crypto.subtle.encapsulateKey(
  { name: "ML-KEM-768" },
  keyPair.publicKey,
  { name: "AES-GCM", length: 128 },
  true,
  ["encrypt"],
);
console.log(
  "key",
  Object.keys(encapsulated).sort().join(","),
  encapsulated.sharedKey.type,
  encapsulated.sharedKey.algorithm.name,
  encapsulated.ciphertext.byteLength,
);
const imported = await crypto.subtle.decapsulateKey(
  { name: "ML-KEM-768" },
  keyPair.privateKey,
  encapsulated.ciphertext,
  { name: "AES-GCM", length: 128 },
  true,
  ["encrypt"],
);
const encapsulatedRaw = await crypto.subtle.exportKey("raw", encapsulated.sharedKey);
const recoveredRaw = await crypto.subtle.exportKey("raw", imported);
console.log(
  "key recovered",
  imported.type,
  imported.algorithm.name,
  encapsulatedRaw.byteLength,
  Buffer.from(recoveredRaw).equals(Buffer.from(encapsulatedRaw)),
);

const context = new Uint8Array([1, 2, 3]);
const otherContext = new Uint8Array([9, 9, 9]);
const withContext = await crypto.subtle.encapsulateBits({ name: "ML-KEM-768", context }, keyPair.publicKey);
const sameContext = await crypto.subtle.decapsulateBits(
  { name: "ML-KEM-768", context },
  keyPair.privateKey,
  withContext.ciphertext,
);
const differentContext = await crypto.subtle.decapsulateBits(
  { name: "ML-KEM-768", context: otherContext },
  keyPair.privateKey,
  withContext.ciphertext,
);
const noContext = await crypto.subtle.decapsulateBits(
  { name: "ML-KEM-768" },
  keyPair.privateKey,
  withContext.ciphertext,
);
const recovers = (candidate: ArrayBuffer): boolean =>
  Buffer.from(candidate).equals(Buffer.from(withContext.sharedKey));
console.log("context ignored", recovers(sameContext), recovers(differentContext), recovers(noContext));
let contextReads = 0;
const trapped = {
  name: "ML-KEM-768" as const,
  get context(): never {
    contextReads += 1;
    throw new Error("context read");
  },
};
const trappedEnc = await crypto.subtle.encapsulateBits(trapped, keyPair.publicKey);
await crypto.subtle.decapsulateBits(trapped, keyPair.privateKey, trappedEnc.ciphertext);
console.log("context reads", contextReads);

const failure = async (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => "resolved",
    (error: { name: string; message: string }) => `${error.name}: ${error.message.slice(0, 40)}`,
  );
console.log(
  "private key",
  await failure(crypto.subtle.encapsulateBits({ name: "ML-KEM-768" }, keyPair.privateKey)),
);
console.log(
  "short ciphertext",
  await failure(
    crypto.subtle.decapsulateBits({ name: "ML-KEM-768" }, keyPair.privateKey, new Uint8Array(4)),
  ),
);
