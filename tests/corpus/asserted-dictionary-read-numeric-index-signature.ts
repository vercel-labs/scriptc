// A numeric index signature answers a missing element with undefined, just
// as a string index signature does: a non-null asserted read keeps that
// undefined, so arithmetic computes NaN and typeof answers "undefined".
export {};

type NumericDict = { [index: number]: number };
const raw: unknown = {};
const dict = raw as NumericDict;
const direct = dict[0]! + 1;
const value = dict[0]!;
console.log(direct, value + 1, typeof value, String(value));
