// @ts-check
export class Counter {
  /** @param {number} a */
  write(a) {
    console.log("write", a);
  }
}
export class Tally {
  /**
   * @param {number} a
   * @returns {number}
   */
  write(a) {
    console.log("r", a);
    return a;
  }
}
