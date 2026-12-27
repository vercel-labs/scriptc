// @normalize-pid
import { createSecretKey, generateKeyPairSync, KeyObject } from "node:crypto";
import type { webcrypto } from "node:crypto";

const sha3Key = createSecretKey(Buffer.alloc(16, 7)).toCryptoKey({ name: "HMAC", hash: "SHA3-256" }, false, ["sign"]);
const hmac = sha3Key.algorithm as webcrypto.HmacKeyAlgorithm;
console.log("sha3", sha3Key.algorithm.name, hmac.hash.name, sha3Key.extractable);
console.log("sha3 usages", sha3Key.usages.join(","));

const aesKey = createSecretKey(Buffer.alloc(16, 9)).toCryptoKey({ name: "AES-GCM" }, false, ["encrypt"]);
const fromSecret = KeyObject.from(aesKey);
console.log("from secret", fromSecret.type, fromSecret.symmetricKeySize, Buffer.from(fromSecret.export()).toString("hex"));

const seen: string[] = [];
process.on("warning", (warning) => {
  const code = (warning as Error & { code?: string }).code;
  seen.push(`${warning.name}:${code ?? "none"}`);
});

const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
const privateKey = pair.privateKey.toCryptoKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
const publicKey = pair.publicKey.toCryptoKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
console.log("from private", KeyObject.from(privateKey).asymmetricKeyType);
console.log("from public", KeyObject.from(publicKey).asymmetricKeyType, publicKey.extractable);

const roundTrip = KeyObject.from(privateKey).toCryptoKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
console.log("round trip", roundTrip.type, roundTrip.extractable, roundTrip.usages.join(","));

const ed = generateKeyPairSync("ed25519");
const edPublic = ed.publicKey.toCryptoKey({ name: "Ed25519" }, true, ["verify"]);
console.log("ed25519", KeyObject.from(edPublic).asymmetricKeyType, KeyObject.from(edPublic).toCryptoKey({ name: "Ed25519" }, true, ["verify"]).algorithm.name);

const x = generateKeyPairSync("x25519");
const xPrivate = x.privateKey.toCryptoKey({ name: "X25519" }, false, ["deriveBits"]);
console.log("x25519", KeyObject.from(xPrivate).asymmetricKeyType, xPrivate.extractable);

try {
  KeyObject.from({} as unknown as webcrypto.CryptoKey);
} catch (error) {
  const err = error as NodeJS.ErrnoException;
  console.log("from other", err.name, err.code, err.message);
}

process.on("exit", () => {
  console.log("warnings", seen.join(" | "));
});
