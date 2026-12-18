export function describe(value) {
  return [value.name, value.size, value.note];
}

export function total(value) {
  return value.a + value.b + value.c;
}
