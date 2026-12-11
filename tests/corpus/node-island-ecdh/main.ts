// @requires-libnode
// An ECDH object returned by a Node-island package: the typed methods run
// the island's own implementation rather than throwing Illegal invocation.
import { makeEcdh } from "ecdhkit";

const left = makeEcdh("prime256v1");
const right = makeEcdh("prime256v1");
left.setPrivateKey(Buffer.from("01".padStart(64, "0"), "hex"));
right.setPrivateKey(Buffer.from("02".padStart(64, "0"), "hex"));
const leftPublic = left.getPublicKey("hex", "compressed");
const rightPublic = right.getPublicKey("hex", "compressed");
const leftSecret = left.computeSecret(rightPublic, "hex", "hex");
const rightSecret = right.computeSecret(leftPublic, "hex", "hex");
console.log("ecdh", leftPublic, rightPublic, leftSecret === rightSecret, leftSecret.length);

const generated = makeEcdh("prime256v1");
const publicKey = generated.generateKeys("base64url");
console.log("generate", publicKey.length, generated.getPrivateKey("hex").length);
