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

// An element appended to a JSDoc-typed array: the array holds the value the
// program pushed.
/** @type {{ first: string, second: string }[]} */
const list = []
list.push({ first: "one" })
console.log(list.length, list[0].second)

// A class value where a generic declaration requires a typed record.
function TagClass() {}
TagClass.value = 1
console.log(map(TagClass, (self) => self.value))
