/** @param {{ a: number, b: number, c: number }} value */
export function pick(value) {
  return value.b;
}

/**
 * @param {{ a: number, b: number, c: number }} value
 * @returns {number}
 */
export function pickTyped(value) {
  return value.c;
}

/** @param {{ a: number, b: number, c: number }} value */
export function wrap(value) {
  return pick(value);
}
