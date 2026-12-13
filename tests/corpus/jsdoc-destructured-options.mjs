/**
 * @template T
 * @param {string} options.value
 * @param {(value: string) => T} options.schema
 * @returns {Promise<T>}
 */
async function validate({ value, schema }) {
  return schema(value);
}

/** @param {number} options.count */
function double({ count: n }) {
  return 2 * n;
}

/** @param {boolean} options.enabled */
function enabled({ enabled = true }) {
  return enabled;
}

/** @param {string} input */
function measure({ length }) {
  return length;
}

console.log(await validate({ value: "good", schema: x => x.toUpperCase() }));
console.log(double({ count: 21 }), enabled({ enabled: false }), enabled({}));
console.log(measure("hello"));
