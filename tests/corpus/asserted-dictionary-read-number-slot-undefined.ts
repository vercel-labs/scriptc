// A number | undefined parameter can hold the absence itself, so a non-null
// asserted dictionary read passes its undefined through untouched instead of
// turning it into a NaN. Only a parameter typed exactly number takes the
// ToNumber conversion.
interface NumDict {
  [n: number]: number;
}
function take(s: number | undefined): void {
  console.log("take", s);
}
const raw: unknown = {};
const rec = raw as NumDict;
take(rec[5]!);
