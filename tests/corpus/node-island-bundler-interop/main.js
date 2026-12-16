// @requires-libnode
// esbuild's CommonJS output for `import ... from "<pkg>"` of an external
// package: __toESM(require(...)) copies the module object's own properties
// with Object.getOwnPropertyNames, Object.getOwnPropertyDescriptor and
// Object.defineProperty onto Object.create(Object.getPrototypeOf(module)).
// The packages run in Node islands, so each of those operations reaches an
// island object.
"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if ((from && typeof from === "object") || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, {
          get: () => from[key],
          enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable,
        });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (
  (target = mod != null ? __create(__getProtoOf(mod)) : {}),
  __copyProps(
    isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
    mod,
  )
);

var kit = require("interop-kit");
var import_kit = __toESM(kit);

console.log("names", __getOwnPropNames(kit).join(","));
console.log("keys", Object.keys(import_kit).join(","));
console.log("default", import_kit.default === kit);
console.log("add", import_kit.add(2, 3), import_kit.calls);
console.log("version", import_kit.version);
var counter = new import_kit.Counter(5);
console.log("class", counter.next(), counter.next());
console.log("hidden", import_kit.hidden, Object.keys(import_kit).includes("hidden"));
console.log("proto", __getProtoOf(import_kit) === __getProtoOf(kit));
console.log("own", __hasOwnProp.call(import_kit, "add"), __hasOwnProp.call(import_kit, "missing"));

// The descriptors themselves, as the island reports them.
for (const key of __getOwnPropNames(kit)) {
  const d = __getOwnPropDesc(kit, key);
  const shape = "get" in d ? `accessor get=${typeof d.get} set=${typeof d.set}` : `data ${typeof d.value} writable=${d.writable}`;
  console.log("desc", key, shape, `enumerable=${d.enumerable}`, `configurable=${d.configurable}`);
}
console.log("absent", __getOwnPropDesc(kit, "missing") === undefined);

// The issue's copy loop: descriptors re-defined on a plain object.
var copy = {};
for (const key of __getOwnPropNames(kit)) __defProp(copy, key, __getOwnPropDesc(kit, key));
console.log("copy", Object.keys(copy).join(","), copy.add(1, 1), copy.hidden, copy.calls);

var esm = require("interop-esm-kit");
var import_esm = __toESM(esm);
console.log("esm names", __getOwnPropNames(esm).join(","));
console.log("esm", import_esm.default("ada"), import_esm.shout("hi"), Object.keys(import_esm).join(","));
var node_mode = __toESM(esm, 1);
console.log("node mode", node_mode.default === esm, typeof node_mode.shout);


// Members the namespace does not own come from its island prototype.
console.log("inherited", typeof import_kit.hasOwnProperty, import_kit.missing, "toString" in import_kit);
console.log("json", JSON.stringify(import_kit));

// A native object whose prototype is an island instance: reads, `in` and an
// inherited island method that writes through `this`.
var sub = __create(new kit.Counter(1));
console.log("sub", sub.n, "n" in sub, "next" in sub, "nope" in sub);
console.log("sub next", sub.next(), sub.n, Object.keys(sub).join(","));

// A memoizing getter on an island prototype runs with each object as
// `this`: each keeps its own value, and the shared prototype stays clean.
var lazyProto = kit.Lazy.prototype;
var first = __create(lazyProto);
var second = __create(lazyProto);
console.log("memo", first.id, second.id, first.id, second.id);
console.log("memo own", Object.keys(first).join(","), Object.keys(second).join(","), typeof __getOwnPropDesc(lazyProto, "id").get);
console.log("seen", first.seen, first.seen, second.seen, first.reads, second.reads, __hasOwnProp.call(lazyProto, "reads"));
