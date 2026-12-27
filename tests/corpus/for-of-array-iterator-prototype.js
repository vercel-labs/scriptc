"use strict";

// Capture the iterator's next once, even when the prototype getter replaces
// itself mid-loop. Calling the builtin on this also checks the iterator brand.
/** @type {any} */
const probe = JSON.parse("[]");
const arrayIteratorProto = Object.getPrototypeOf(probe[Symbol.iterator]());
const builtinNext = arrayIteratorProto.next;
let nextReads = 0;
Object.defineProperty(arrayIteratorProto, "next", {
  configurable: true,
  get() {
    nextReads++;
    return function () {
      const step = builtinNext.call(this);
      return { value: step.value * 10, done: step.done };
    };
  },
});
/** @param {any} list */
function captureNext(list) {
  let seen = "";
  for (const item of list) {
    seen += `${item},`;
    Object.defineProperty(arrayIteratorProto, "next", {
      configurable: true,
      writable: true,
      value: builtinNext,
    });
  }
  return seen;
}
const captured = captureNext(JSON.parse("[1, 2]"));
console.log("captured next", captured, nextReads);

// The return getter is installed after the builtin next was captured. It
// gets the same iterator as its returned method; the iterator's next index
// is still 1, and close must not reopen the now-overridden array iterator.
/** @param {any} list */
function installReturn(list) {
  let closed = "not closed";
  for (const item of list) {
    Object.defineProperty(arrayIteratorProto, "return", {
      configurable: true,
      get() {
        const receiver = this;
        return function () {
          closed = `${item}:${this === receiver}:${builtinNext.call(this).value}`;
          return {};
        };
      },
    });
    list[Symbol.iterator] = function () {
      throw new Error("unexpected second iterator open");
    };
    break;
  }
  delete arrayIteratorProto.return;
  return closed;
}
console.log("late return", installReturn(JSON.parse("[4, 5, 6]")));
