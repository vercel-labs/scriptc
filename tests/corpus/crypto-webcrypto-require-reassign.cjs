// A reassignable require binding can hold another object later, so the
// WebCrypto lowering follows only a const binding of the module.
const crypto = require("node:crypto");

let m = require("node:crypto");
m = { subtle: { digest() { throw new Error("wrap-module"); } } };
try {
  m.subtle.digest("SHA-256", Buffer.from([1]));
  console.log("m no throw");
} catch (e) {
  console.log("m threw", e.message);
}

const mod = require("node:crypto");
let webcrypto = mod.webcrypto;
webcrypto = { subtle: { digest() { throw new Error("wrap-webcrypto"); } } };
try {
  webcrypto.subtle.digest("SHA-256", Buffer.from([2]));
  console.log("w no throw");
} catch (e) {
  console.log("w threw", e.message);
}

const c = require("node:crypto");
c.webcrypto.subtle.digest("SHA-256", Buffer.from([3])).then((d) => console.log("const digest", d.byteLength));

// A let or var require binding the program never reassigns keeps the fast
// path, as does a never-reassigned destructuring.
let cLet = require("node:crypto");
cLet.webcrypto.subtle.digest("SHA-256", Buffer.from([4])).then((d) => console.log("let digest", d.byteLength));

var dVar = require("node:crypto");
dVar.webcrypto.subtle.digest("SHA-256", Buffer.from([5])).then((x) => console.log("var digest", x.byteLength));

let eLet = require("node:crypto");
console.log("let random", eLet.webcrypto.getRandomValues(new Uint8Array(4)).length);

let { webcrypto: wc } = require("node:crypto");
wc.subtle.digest("SHA-256", Buffer.from([6])).then((y) => console.log("destructured let digest", y.byteLength));

var { webcrypto: wc2 } = require("node:crypto");
wc2.subtle.digest("SHA-256", Buffer.from([7])).then((z) => console.log("destructured var digest", z.byteLength));

// A binding initialised only inside a branch, or read from a closure before
// its initialiser, is read at run time and fails as in Node.
if (false) {
  var conditionalWebcrypto = require("node:crypto").webcrypto;
}
try {
  conditionalWebcrypto.subtle.digest("SHA-256", Buffer.from([8]));
  console.log("conditional no throw");
} catch (e) {
  console.log("conditional threw", e.name, e.message);
}

function earlyReader() {
  return earlyWebcrypto.subtle.digest("SHA-256", Buffer.from([9]));
}
try {
  earlyReader();
  console.log("early no throw");
} catch (e) {
  console.log("early threw", e.name, e.message);
}
let earlyWebcrypto = crypto.webcrypto;
console.log("early after init", typeof earlyWebcrypto);

// A closure or arrow created after the initialiser, an IIFE run after it and
// a function declaration whose calls all follow it keep the fast path.
let closureCrypto = require("node:crypto");
function hashClosure() {
  return closureCrypto.webcrypto.subtle.digest("SHA-256", Buffer.from([10]));
}
hashClosure().then((d) => console.log("closure use", d.byteLength));

let arrowCrypto = require("node:crypto");
const arrowDigest = () => arrowCrypto.webcrypto.subtle.digest("SHA-256", Buffer.from([11]));
arrowDigest().then((d) => console.log("arrow use", d.byteLength));

let iifeCrypto = require("node:crypto");
(() => iifeCrypto.webcrypto.subtle.digest("SHA-256", Buffer.from([12])))().then((d) =>
  console.log("iife use", d.byteLength),
);

let declaredAfterCrypto = require("node:crypto");
function declaredAfter() {
  return declaredAfterCrypto.webcrypto.subtle.digest("SHA-256", Buffer.from([13]));
}
declaredAfter().then((d) => console.log("declared-after use", d.byteLength));

for (let i = 0; i < 0; i++) {
  var loopWebcrypto = require("node:crypto").webcrypto;
}
try {
  loopWebcrypto.subtle.digest("SHA-256", Buffer.from([14]));
  console.log("loop no throw");
} catch (e) {
  console.log("loop threw", e.name, e.message);
}
