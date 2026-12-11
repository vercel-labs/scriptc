/** @param {{ name: string, size: number, note: string }} value */
export function describe(value) {
  return [value.name, value.size, value.note];
}

/** @param {{ a: number, b: number, c: number }} value */
export function total(value) {
  return value.a + value.b + value.c;
}
