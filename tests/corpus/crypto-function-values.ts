// crypto members read as values: every supported member answers a function
// whose name, length and typeof are Node's, identity holds across reads and
// across the named-import and namespace spellings, and a value called later
// runs what the direct call runs. The random members print shapes, never
// bytes.
import * as crypto from "node:crypto";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const members: any[] = [
  crypto.randomUUID, crypto.randomBytes, crypto.randomFillSync, crypto.randomInt,
  crypto.generatePrimeSync, crypto.generateKeyPairSync, crypto.generateKeySync,
  crypto.createHash, crypto.createHmac, crypto.createMac, crypto.hash,
  crypto.timingSafeEqual, crypto.getRandomValues, crypto.createSecretKey,
  crypto.createPrivateKey, crypto.createPublicKey, crypto.createSign, crypto.createVerify,
  crypto.pbkdf2Sync, crypto.pbkdf2, crypto.hkdfSync, crypto.hkdf, crypto.scryptSync, crypto.scrypt,
  crypto.createCipheriv, crypto.createDecipheriv, crypto.createECDH,
  crypto.createDiffieHellman, crypto.getDiffieHellman, crypto.createDiffieHellmanGroup,
  crypto.checkPrimeSync, crypto.getCipherInfo, crypto.sign, crypto.verify,
  crypto.publicEncrypt, crypto.privateDecrypt, crypto.privateEncrypt, crypto.publicDecrypt,
  crypto.diffieHellman, crypto.encapsulate, crypto.decapsulate, crypto.generateKeyPair,
  crypto.setEngine, crypto.secureHeapUsed,
];
for (const member of members) console.log(JSON.stringify(member.name), member.length, typeof member);

console.log("names", crypto.getDiffieHellman === crypto.createDiffieHellmanGroup);
console.log("identity", createHash === crypto.createHash, createHash === createHash);
console.log("named import", randomBytes === crypto.randomBytes);
console.log("timing named", timingSafeEqual === crypto.timingSafeEqual);

const hash = crypto.createHash;
console.log("digest", hash("sha256").update("abc").digest("hex"));
const hmac = crypto.createHmac;
console.log("hmac", hmac("sha256", "key").update("abc").digest("hex"));
const kdf = crypto.hkdfSync;
console.log("hkdf", Buffer.from(kdf("sha256", "ikm", "salt", "info", 16) as ArrayBuffer).toString("hex"));
const pbkdf = crypto.pbkdf2Sync;
console.log("pbkdf2", pbkdf("pw", "salt", 2, 16, "sha256").toString("hex"));
const scrypt = crypto.scryptSync;
console.log("scrypt", scrypt("pw", "salt", 16).toString("hex"));

const bytes = crypto.randomBytes;
console.log("randomBytes", bytes(4).length);
bytes(3, (error: unknown, buffer: any) => console.log("randomBytes cb", error === null, buffer.length));

const fill = crypto.randomFillSync;
const target = Buffer.alloc(4);
console.log("fill", fill(target, 0, 2) === target);
const safe = crypto.timingSafeEqual;
console.log("safe", safe(Buffer.from("ab"), Buffer.from("ab")), safe(Buffer.from("ab"), Buffer.from("cd")));
const info = crypto.getCipherInfo;
console.log("cipher", (info("aes-128-cbc") as any).name, (info("aes-128-cbc") as any).keyLength);
const prime = crypto.checkPrimeSync;
console.log("prime", prime(Buffer.from([11])), prime(Buffer.from([9])));
const ecdh = crypto.createECDH;
const curve = ecdh("prime256v1");
curve.generateKeys();
console.log("ecdh", curve.getPrivateKey().length > 0);
const group = crypto.getDiffieHellman;
console.log("group", group("modp14").getPrime().length > 0);
console.log("heap", typeof crypto.secureHeapUsed());
