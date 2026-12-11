// The native WebCrypto surface is crypto.subtle's secret-key slice and its
// ECDSA, Ed25519 and RSA algorithms, called directly on crypto.subtle. A
// const alias of crypto.subtle lowers its method calls, and its value is the
// Crypto object's own SubtleCrypto; its methods taken as values are refused
// by name. The bundled declarations omit the other SubtleCrypto methods
// (node-types/fenced.ts pins their fence under @types/node).
const subtle = crypto.subtle;
console.log(typeof subtle);

console.log(typeof crypto.subtle.sign);
