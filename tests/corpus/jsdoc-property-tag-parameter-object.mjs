// A qualified JSDoc tag without a parent object tag (`@param {string}
// options.value`) documents a property of a destructured parameter.
// TypeScript applies the property's type to the parameter itself, which a
// checked file rejects; Node hands the callee the object the caller passed,
// so the pattern reads its properties from that object. The tags below cover
// a record, a callback, an array, a quoted brace, a Unicode name, the @arg
// alias and a signature whose parameters carry different tags.

/**
 * @template T
 * @param {string} options.value
 * @param {(value: string) => T} options.schema
 * @returns {Promise<T>}
 */
async function validateTypes({ value, schema }) {
  return schema(value);
}

/**
 * @param {number} options.count
 * @param {string} options.label
 */
function describe({ count, label }) {
  return `${label}:${count}`;
}

/** @param {number} options.count */
function readOr({ count = 0 } = {}) {
  return count;
}

/** @param {string} options.meta.tag */
function tagOf({ meta: { tag } }) {
  return tag;
}

/** @param {{ kind: "{" }} options.meta */
function kindOf({ meta }) {
  return meta.kind;
}

/** @arg {number} config.count */
function twiceCount({ count }) {
  return count * 2;
}

/** @param {string} 選択.value */
function chosen({ value }) {
  return value;
}

/**
 * @param {string} label
 * @param {number} options.n
 */
function labeled(label, { n }) {
  return `${label}:${n}`;
}

const registry = {
  /**
   * @param {string} options.name
   */
  upper({ name }) {
    return name.toUpperCase();
  },
};

class Box {
  /**
   * @param {string} options.label
   */
  label({ label }) {
    return `[${label}]`;
  }
}

/**
 * @param {number} config.size
 */
const double = ({ size } = { size: 2 }) => size * 2;

console.log(await validateTypes({ value: "good", schema: (x) => x.toUpperCase() }));
console.log(describe({ count: 3, label: "items" }));
console.log(readOr(), readOr({}), readOr({ count: 7 }));
console.log(tagOf({ meta: { tag: "deep" } }));
console.log(kindOf({ meta: { kind: "{" } }));
console.log(twiceCount({ count: 4 }), chosen({ value: "chosen" }));
console.log(labeled("label", { n: 5 }));
console.log(registry.upper({ name: "ada" }));
console.log(new Box().label({ label: "box" }));
console.log(double(), double({ size: 5 }));
