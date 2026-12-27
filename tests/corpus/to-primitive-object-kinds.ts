// ToString, toUSVString and the numeric/default hints ask an object's
// Symbol.toPrimitive member before the value's own text, for arrays, byte
// views, functions and native handles as well as plain objects: a hook on a
// URL answers before the href. An explicit .toString() is a method call, not
// ToString, so it answers the kind's own text without reading the member. A
// member that answers undefined leaves the ordinary conversion in charge and
// is read exactly once on every hint.
import { toUSVString } from "node:util";

let calls = 0;
const url: any = new URL("https://example.com/a?b=1");
url[Symbol.toPrimitive] = function (hint: string) {
  calls += 1;
  return "url:" + hint;
};
console.log("string", String(url), calls);
console.log("usv", toUSVString(url), calls);
const record: any = { u: url };
console.log("params", new URLSearchParams(record).toString(), calls);
console.log("number", Number(url), calls);
console.log("add", url + 1, calls);
console.log("method", url.toString(), calls);

// A getter that declines the conversion is read once for the numeric and
// default hints, and the href is the ordinary answer after it.
const getterUrl: any = new URL("https://example.com/a?b=1");
let getterReads = 0;
Object.defineProperty(getterUrl, Symbol.toPrimitive, {
  get() {
    getterReads += 1;
    return undefined;
  },
});
getterReads = 0;
console.log("number getter", Number(getterUrl), getterReads);
getterReads = 0;
console.log("add getter", getterUrl + 1, getterReads);
getterReads = 0;
console.log("string getter", String(getterUrl), getterReads);
getterReads = 0;
console.log("method getter", getterUrl.toString(), getterReads);

// An array's join does not hide a hook either, and its explicit toString
// still joins.
let arrayCalls = 0;
const array: any = [1, 2];
array[Symbol.toPrimitive] = function (hint: string) {
  arrayCalls += 1;
  return "array:" + hint;
};
console.log("array", String(array), arrayCalls);
console.log("array method", array.toString());

// A byte view carries the real well-known symbol as an own member.
const view: any = new Uint8Array([1, 2]);
view[Symbol.toPrimitive] = function (hint: string) {
  return "view:" + hint;
};
console.log("view", String(view));

// A function answers the member before its source text, and an explicit
// toString keeps the source.
const fn: any = function named() {};
fn[Symbol.toPrimitive] = function () {
  return "fn:hook";
};
console.log("fn", String(fn));
console.log("fn method", fn.toString());

// DOMException converts its message with ToString, so an array's member
// answers there instead of the join.
const messageHook: any = [1, 2];
messageHook[Symbol.toPrimitive] = function () {
  return "array-hook";
};
const domex = new DOMException(messageHook);
console.log("domex", domex.message);

// Another native handle keeps the same rule.
const pattern: any = /x/;
pattern[Symbol.toPrimitive] = function (hint: string) {
  return "regexp:" + hint;
};
console.log("regexp", String(pattern));

// A getter answering undefined runs once, and the object's own toString
// answers the conversion.
let reads = 0;
const plain: any = {
  get [Symbol.toPrimitive]() {
    reads += 1;
    return undefined;
  },
  toString() {
    return "plain";
  },
};
console.log("undefined", `${plain}`, reads);
console.log("undefined string", String(plain), reads);
