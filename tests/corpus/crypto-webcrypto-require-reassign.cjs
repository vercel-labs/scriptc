// A require binding of node:crypto the program never reassigns keeps the
// WebCrypto fast path in any scope that runs after its initializer, and a
// use before the initializer throws as Node does. A reassigned binding, a
// conditional initializer and a loop-hoisted var keep the ordinary lane.
const crypto = require("node:crypto");

let m = require("node:crypto");
m = { subtle: { digest() { throw new Error("wrap-module"); } } };
try {
  m.subtle.digest("SHA-256", Buffer.from([12]));
  console.log("m no throw");
} catch (e) {
  console.log("m threw", e.message);
}

async function main() {
  const c = require("node:crypto");
  console.log("const digest", (await c.webcrypto.subtle.digest("SHA-256", Buffer.from([1]))).byteLength);

  let cLet = require("node:crypto");
  console.log("let digest", (await cLet.webcrypto.subtle.digest("SHA-256", Buffer.from([2]))).byteLength);
  var dVar = require("node:crypto");
  console.log("var digest", (await dVar.webcrypto.subtle.digest("SHA-256", Buffer.from([3]))).byteLength);
  console.log("let random", cLet.webcrypto.getRandomValues(new Uint8Array(4)).length);

  let { webcrypto: wc } = require("node:crypto");
  console.log("destructured let digest", (await wc.subtle.digest("SHA-256", Buffer.from([4]))).byteLength);
  var { webcrypto: wc2 } = require("node:crypto");
  console.log("destructured var digest", (await wc2.subtle.digest("SHA-256", Buffer.from([5]))).byteLength);

  let closureCrypto = require("node:crypto");
  function hashClosure() {
    return closureCrypto.webcrypto.subtle.digest("SHA-256", Buffer.from([6]));
  }
  console.log("closure use", (await hashClosure()).byteLength);
  let arrowCrypto = require("node:crypto");
  const arrowDigest = () => arrowCrypto.webcrypto.subtle.digest("SHA-256", Buffer.from([7]));
  console.log("arrow use", (await arrowDigest()).byteLength);
  let iifeCrypto = require("node:crypto");
  const iife = (() => iifeCrypto.webcrypto.subtle.digest("SHA-256", Buffer.from([8])))();
  console.log("iife use", (await iife).byteLength);
  let declaredAfterCrypto = require("node:crypto");
  function declaredAfter() {
    return declaredAfterCrypto.webcrypto.subtle.digest("SHA-256", Buffer.from([9]));
  }
  console.log("declared-after use", (await declaredAfter()).byteLength);

  await new Promise((resolve) => {
    let cbCrypto = require("node:crypto");
    function cb() {
      cbCrypto.webcrypto.subtle.digest("SHA-256", Buffer.from([10])).then((d) => {
        console.log("callback use", d.byteLength);
        resolve(undefined);
      });
    }
    setTimeout(cb, 1);
  });

  let innerCrypto = require("node:crypto");
  function inner() {
    return innerCrypto.webcrypto.subtle.digest("SHA-256", Buffer.from([11]));
  }
  function outer() {
    return inner();
  }
  console.log("nested use", (await outer()).byteLength);

  if (false) {
    var conditionalWebcrypto = require("node:crypto").webcrypto;
  }
  try {
    conditionalWebcrypto.subtle.digest("SHA-256", Buffer.from([13]));
    console.log("conditional no throw");
  } catch (e) {
    console.log("conditional threw", e.name, e.message);
  }

  for (let i = 0; i < 0; i++) {
    var loopWebcrypto = require("node:crypto").webcrypto;
  }
  try {
    loopWebcrypto.subtle.digest("SHA-256", Buffer.from([14]));
    console.log("loop no throw");
  } catch (e) {
    console.log("loop threw", e.name, e.message);
  }

  function earlyReader() {
    return earlyWebcrypto.subtle.digest("SHA-256", Buffer.from([15]));
  }
  try {
    earlyReader();
    console.log("early no throw");
  } catch (e) {
    console.log("early threw", e.name, e.message);
  }
  let earlyWebcrypto = crypto.webcrypto;
  console.log("early after init", typeof earlyWebcrypto);
}

void main();
