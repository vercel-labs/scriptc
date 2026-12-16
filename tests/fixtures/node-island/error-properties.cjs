"use strict";
const error = new Error("initial");
const sentinel = {};
let lateReads = 0;
let nameReads = 0;
let methodReads = 0;
exports.fail = () => { throw error; };
exports.same = (value) => value === error;
exports.sentinel = (value) => value === sentinel;
exports.summary = () => [error.name, error.message, error.stack, error.code, error.cause].join("|");
exports.mutate = () => Object.assign(error, {
  name: "NodeName", message: "NodeMessage", stack: "NodeStack", code: "E_NODE", cause: "NodeCause",
});
exports.partial = () => ({
  message: "partial",
  get code() { throw sentinel; },
  get name() { lateReads++; return "late"; },
});
exports.lateReads = () => lateReads;
exports.rejectCode = () => Object.defineProperty(error, "code", {
  configurable: true,
  get() { return "E_READ"; },
  set() { throw sentinel; },
});
exports.observeName = () => Object.defineProperty(error, "name", {
  configurable: true,
  get() { nameReads++; return "getter"; },
});
exports.nameReads = () => nameReads;
exports.removeOptional = () => { delete error.stack; delete error.code; delete error.cause; };
exports.throwingPrototype = () => new Proxy({}, { getPrototypeOf() { throw sentinel; } });
exports.replaceToString = () => Object.defineProperty(error, "toString", {
  configurable: true, value: () => "replacement",
});
exports.getterToString = () => Object.defineProperty(error, "toString", {
  configurable: true,
  get() { methodReads++; return function () { return this.message; }; },
});
exports.methodReads = () => methodReads;
