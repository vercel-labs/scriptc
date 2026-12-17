// The same crypto values through require(): the CommonJS and ES module
// spellings answer one function per member.
const crypto = require("node:crypto");
const { createHash, randomBytes } = require("node:crypto");

const hash = crypto.createHash;
console.log(hash === crypto.createHash, createHash === crypto.createHash);
console.log(randomBytes === crypto.randomBytes, hash !== randomBytes);
console.log(hash("sha256").update("abc").digest("hex"));
console.log(JSON.stringify(crypto.timingSafeEqual.name), crypto.timingSafeEqual.length);
console.log(crypto.getDiffieHellman === crypto.createDiffieHellmanGroup);
