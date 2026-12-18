/** @param {{ a: number, b: number, c: number }} value */
function totalImpl(value) {
  return value.a + value.b + value.c;
}

export { totalImpl as total };
