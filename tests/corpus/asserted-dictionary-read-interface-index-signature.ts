// An interface with a numeric index signature answers a missing element with
// undefined: a non-null asserted read through a cast keeps that undefined, so
// typeof answers "undefined" and String prints it.
export {};

interface NumRec {
  [n: number]: string;
}
const raw: unknown = {};
const value = (raw as NumRec)[5]!;
console.log(typeof value, String(value));
