// The typed ECDH methods: fixed private keys reproduce the same public
// point and shared secret on both sides in every encoding, and
// generateKeys/getPrivateKey/getPublicKey answer their lengths.
import { createECDH } from "node:crypto";

const left = createECDH("prime256v1");
left.setPrivateKey(Buffer.from("01".padStart(64, "0"), "hex"));
const right = createECDH("prime256v1");
right.setPrivateKey(Buffer.from("02".padStart(64, "0"), "hex"));
const leftPublic = left.getPublicKey("hex", "compressed");
const rightPublic = right.getPublicKey("hex", "compressed");
console.log("public", leftPublic, rightPublic);
const leftSecret = left.computeSecret(rightPublic, "hex", "hex");
const rightSecret = right.computeSecret(leftPublic, "hex", "hex");
console.log("secret", leftSecret, leftSecret === rightSecret);
console.log("private", left.getPrivateKey("hex"));

const generated = createECDH("prime256v1");
const publicKey = generated.generateKeys("base64url");
console.log(
  "generate",
  publicKey.length,
  generated.getPrivateKey("hex").length,
  generated.getPublicKey("base64url", "compressed").length,
);
