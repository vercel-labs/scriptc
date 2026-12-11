"use strict";
const { make } = require("island-ctor-pkg");

try {
  JSON.parse("{}");
} catch {
  console.log("handler");
}

class A {
  constructor(n) {
    this.v = n;
  }
}

const a = make(A);
exports.A = A;
exports.made = a;
