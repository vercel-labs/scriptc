// A type may declare a numeric index signature beside a wider string one.
// A string-keyed read consults the string signature: a present string stays
// a string (it is not validated against the numeric value type) and a
// missing key keeps its undefined arm. A numeric key still reads the
// numeric signature's value.
interface Mixed {
  [n: number]: number;
  [k: string]: string | number;
}
function take(v: string | number): void {
  console.log("take", v);
}
const rec = { x: "hi", 5: 7 } as unknown as Mixed;
const x = rec["x"]!;
console.log(x, typeof x);
const n = rec[5]!;
console.log(n + 1, typeof n);
const missing = rec["gone"]!;
console.log(typeof missing, String(missing));
take(rec["x"]!);
