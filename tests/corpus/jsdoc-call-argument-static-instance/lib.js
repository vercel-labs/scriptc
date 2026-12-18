export class Store {
  static describe(value) {
    return "static:" + value.a + ":" + value.b;
  }

  /** @param {{ a: number, b: number, c: number }} value */
  describe(value) {
    return value.a + value.b + value.c;
  }
}
