// @requires-libnode
// Assignments to a native object whose prototype is a Node island object
// follow [[Set]] (OrdinarySetWithOwnDescriptor): an inherited non-writable
// data property refuses the write, an inherited setter runs with the
// native object as `this`, and neither is shadowed by a new own property.
"use strict";
const kit = require("proto-kit");

function attempt(label, write) {
  try {
    console.log(label, write());
  } catch (error) {
    console.log(label, error.constructor.name, error.message);
  }
}

// A non-writable inherited value.
const ro = Object.create(kit.readOnly);
attempt("ro assign", () => {
  ro.limit = 99;
  return ro.limit;
});
console.log("ro own", Object.keys(ro).join(",") || "-", Object.hasOwn(ro, "limit"), ro.limit, kit.readOnly.limit);
console.log("ro reflect", Reflect.set(ro, "limit", 5), ro.limit);
ro.other = 1;
console.log("ro other", ro.other, Object.keys(ro).join(","));
const deep = Object.create(Object.create(kit.readOnly));
attempt("ro deep", () => {
  deep.limit = 1;
  return deep.limit;
});
Object.defineProperty(ro, "limit", { value: 7, writable: true, enumerable: true, configurable: true });
console.log("ro defined", ro.limit, kit.readOnly.limit, Object.keys(ro).join(","));

// A writable inherited value: the write lands on the native object.
const w = Object.create(kit.writable);
w.count = 2;
console.log("writable", w.count, kit.writable.count, Object.keys(w).join(","));

// An inherited validating setter, and a getter without one.
const account = Object.create(kit.Account.prototype);
account.balance = 5;
console.log("setter", account.balance, Object.keys(account).join(","), Object.hasOwn(account, "balance"));
attempt("setter rejects", () => {
  account.balance = -1;
  return account.balance;
});
console.log("setter reflect", Reflect.set(account, "balance", 8), account.balance, kit.setterCalls());
console.log("setter proto clean", Object.hasOwn(kit.Account.prototype, "_balance"));
attempt("getter only", () => {
  account.id = "mine";
  return account.id;
});
console.log("getter only reflect", Reflect.set(account, "id", "mine"), account.id, Object.hasOwn(account, "id"));

// Frozen island prototypes: their members refuse writes, new keys land on
// the native object.
const settings = Object.create(kit.frozen);
attempt("frozen assign", () => {
  settings.mode = "loose";
  return settings.mode;
});
settings.extra = true;
console.log("frozen extra", settings.extra, Object.keys(settings).join(","), kit.frozen.mode, Object.getOwnPropertyDescriptor(kit.frozen, "mode").writable);
const greeter = Object.create(kit.Frozen.prototype);
attempt("frozen method", () => {
  greeter.greet = () => "bye";
  return greeter.greet();
});
console.log("frozen reflect", Reflect.set(greeter, "greet", null), greeter.greet());

// Own-property questions about an object with a Proxy island prototype
// never reach the Proxy's traps; `in` does, as in Node.
const traced = Object.create(kit.tracing);
Object.defineProperty(traced, "mine", { value: 2, writable: true, enumerable: true, configurable: true });
console.log("own query", kit.ownCheck(traced, "secret"), kit.ownCheck(traced, "mine"), kit.trapLog());
console.log("island read", kit.readKey(traced, "secret"), kit.readKey(traced, "mine"), kit.trapLog());
console.log("native own", Object.hasOwn(traced, "secret"), kit.trapLog());
console.log("in", "secret" in traced, kit.trapLog());

// for-in lists the enumerable keys the island prototype contributes after
// the native object's own, without repeating a shadowed one.
const listed = Object.create(kit.writable);
listed.own = 1;
const seen = [];
for (const key in listed) seen.push(key);
listed.count = 5;
for (const key in listed) seen.push(key);
console.log("for-in", seen.join(","));
const frozenKeys = [];
for (const key in settings) frozenKeys.push(key);
console.log("for-in frozen", frozenKeys.join(","));

// Symbol-keyed writes take the same walk.
const tag = kit.tagged;
const sym = Object.create(tag.proto);
attempt("symbol read only", () => {
  sym[tag.key] = "mine";
  return sym[tag.key];
});
console.log("symbol reflect", Reflect.set(sym, tag.key, "mine"), sym[tag.key], Object.getOwnPropertySymbols(sym).length);

// Only membership probes follow the prototype chain. A native link's own
// property (even with an undefined value) wins over the island's property.
const deepSym = Object.create(sym);
const missing = Symbol("kit.tag");
console.log("symbol inherited", tag.key in sym, Reflect.has(deepSym, tag.key), deepSym[tag.key]);
console.log("symbol absent", missing in deepSym, Reflect.has(deepSym, missing), Object.hasOwn(sym, tag.key));
Object.defineProperty(sym, tag.key, { value: undefined });
console.log("symbol shadowed", tag.key in deepSym, Reflect.has(deepSym, tag.key), deepSym[tag.key], Object.hasOwn(sym, tag.key));

// instanceof walks the island part of the chain as Node does.
console.log("instanceof", account instanceof kit.Account, greeter instanceof kit.Frozen, ro instanceof kit.Account, account instanceof Object);
