// @ts-check
import { map } from "./map.js"

/**
 * @param {{ first: string, second: string, third: string }} candidate
 */
function readMissingTwo(candidate) {
  return candidate.second
}

/**
 * @param {{ first: string, second: string }} candidate
 */
function readMissingOne(candidate) {
  return candidate.second
}

function readUntyped(candidate) {
  return candidate.second
}

// A value that lacks declared properties passes to a JavaScript function;
// Node reads the missing member as undefined.
console.log(readMissingTwo({ first: "one" }))
console.log(readMissingOne({ first: "one" }))
console.log(readUntyped({ first: "one" }))
const stored = readMissingTwo({ first: "one" })
console.log(stored)
const parenthesized = (readMissingTwo({ first: "one" }))
console.log(parenthesized)
function forwardMissing() {
  return readMissingTwo({ first: "one" })
}
console.log(forwardMissing())

// An element appended to a JSDoc-typed array: the array holds the value the
// program pushed.
/** @type {{ first: string, second: string }[]} */
const list = []
list.push({ first: "one" })
console.log(list.length, list[0].second)

// A spread copy of the array holds the elements the program pushed, and a
// property read on a copy element answers what the element holds.
const copy = [...list]
console.log(copy.length, copy[0].first, typeof copy[0].second)
const again = [...copy]
console.log(again.length, again[0].first, typeof again[0].second)
const mixed = [{ first: "b", second: "b" }, ...list]
console.log(mixed.length, mixed[1].first, typeof mixed[1].second)
const nested = [...[...list]]
console.log(nested.length, nested[0].first, typeof nested[0].second)
const slicedCopy = [...list].slice()
console.log(slicedCopy.length, slicedCopy[0].first, typeof slicedCopy[0].second)

// The other array operations over the same array stay Node-identical.
const fromIt = Array.from(list)
const sliced = list.slice()
const joined = list.concat()
console.log(fromIt.length, typeof fromIt[0].second)
console.log(sliced.length, typeof sliced[0].second)
console.log(joined.length, typeof joined[0].second)
for (const item of list) console.log(item.first, typeof item.second)
console.log(JSON.stringify(list))
const [head = { first: "none", second: "none" }] = list
console.log(head.first, typeof head.second)

// Return-position forms of the same result: a conditional, a logical
// operand, a comma expression, try/finally, a method, an async function,
// an awaited call, an async arrow, an async method and a promise chain.
function condValue(flag) {
  return flag ? readMissingTwo({ first: "c" }) : readMissingTwo({ first: "d" })
}
console.log("cond", condValue(true), condValue(false))
function logicalValue() {
  return readMissingTwo({ first: "l" }) || "fallback"
}
console.log("logical", logicalValue())
function commaValue() {
  return (0, readMissingTwo({ first: "m" }))
}
console.log("comma", commaValue())
function tryValue() {
  try {
    return readMissingTwo({ first: "t" })
  } finally {
    /* no-op */
  }
}
console.log("try", tryValue())
class Reader {
  read() {
    return readMissingTwo({ first: "h" })
  }
}
console.log("method", new Reader().read())
async function asyncForward() {
  return readMissingTwo({ first: "i" })
}
async function asyncAwait() {
  return await readMissingTwo({ first: "j" })
}
const asyncArrow = async () => readMissingTwo({ first: "k" })
class AsyncReader {
  async read() {
    return readMissingTwo({ first: "n" })
  }
}
const asyncObject = {
  async method() {
    return readMissingTwo({ first: "o" })
  },
}
asyncObject.method().then((value) => console.log("async-object-method", value))
asyncForward().then((value) => console.log("async", value))
asyncAwait().then((value) => console.log("asyncAwait", value))
asyncArrow().then((value) => console.log("asyncArrow", value))
new AsyncReader().read().then((value) => console.log("asyncMethod", value))

// A class field arrow carries the same value and is called through the field.
class FieldReader {
  read = () => readMissingTwo({ first: "p" })
  static staticRead = () => readMissingTwo({ first: "q" })
  asyncRead = async () => readMissingTwo({ first: "r" })
}
const fieldReader = new FieldReader()
console.log("fieldArrow", fieldReader.read())
console.log("staticFieldArrow", FieldReader.staticRead())
fieldReader.asyncRead().then((value) => console.log("asyncFieldArrow", value))

// A generator hands the value to a for-of consumer, sync and async.
function* generated() {
  yield readMissingTwo({ first: "s" })
}
for (const value of generated()) console.log("generator", value)
async function* asyncGenerated() {
  yield readMissingTwo({ first: "y" })
}
async function drainAsyncGenerator() {
  for await (const value of asyncGenerated()) console.log("asyncGenerator", value)
}
drainAsyncGenerator()

// The iterator protocol's typed reads: a fresh generator's first step, its
// done flag, an early return, and a delegating generator driven by for-of.
console.log("iteratorYield", generated().next().value)
console.log("iteratorDone", generated().next().done)
const early = generated()
console.log("iteratorReturn", early.return().value, early.return().done)
function* delegated() {
  yield* generated()
}
for (const value of delegated()) console.log("delegate", value)
// A generator whose body also returns a widened value: its first step's
// value is read through a stored result, exactly as Node reads it.
function* returning() {
  yield readMissingTwo({ first: "z" })
  return readMissingTwo({ first: "w" })
}
const step = returning().next()
console.log("storedStep", step.value, step.done)

// A class value where a generic declaration requires a typed record.
function TagClass() {}
TagClass.value = 1
console.log(map(TagClass, (self) => self.value))
