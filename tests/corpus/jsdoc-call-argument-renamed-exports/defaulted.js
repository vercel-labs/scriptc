/** @param {{ a: number, b: number, c: number }} value */
function readImpl(value) {
  return value.a * value.b * value.c;
}

export { readImpl as default };
