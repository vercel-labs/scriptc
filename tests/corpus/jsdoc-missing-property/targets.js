// @ts-check
// A checked JavaScript file whose JSDoc annotation declares more properties
// than the value supplies. Node checks no declared type: the value holds what
// the program wrote, and a missing property reads undefined.

/** @type {{ first: string, second: string, third: string }} */
const value = { first: "one" }

/** @type {{ first: string, second: string }} */
const pair = { first: "one" }

/** @type {{ first: string, second: string, third: string }} */
const writable = { first: "one" }

/** @type {{ first: string, second: string, third: string }} */
let reassigned = { first: "a", second: "b", third: "c" }

/** @type {{ (): string, tag: string }} */
const tagless = () => "call"

class Point {
  constructor() {
    this.x = 0
    this.y = 0
  }
}

/** @type {Point} */
const partialPoint = { x: 1 }

class Holder {
  /** @type {{ first: string, second: string, third: string }} */
  item = { first: "one" }
  /** @type {{ first: string, second: string }} */
  pair = { first: "one" }
}

/** @param {{ first?: string, second?: string, third?: string }} candidate */
function readSecond(candidate) {
  return candidate.second
}

const holder = new Holder()
writable.second = "two"
reassigned = { first: "d" }

const spread = { ...value }
const passed = readSecond(value)

module.exports = {
  value,
  pair,
  writable,
  reassigned,
  tagless,
  partialPoint,
  holder,
  spread,
  passed,
  json: JSON.stringify(value),
  keys: Object.keys(value),
}
