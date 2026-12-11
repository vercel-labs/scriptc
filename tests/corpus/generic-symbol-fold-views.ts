// A widening conversion compares a closure's code against the view adapter's
// body. Two adapters with identical bodies must keep distinct entries, or one
// view is taken for the other and the wrong argument checker runs.
interface PA {
  label: string;
}
interface PB {
  label: string;
  z: number;
}
function fA(p: PA, o?: { upper: boolean }): string {
  return o?.upper ? p.label.toUpperCase() : p.label;
}
function fB(p: PB, o?: { upper: boolean }): string {
  return o?.upper ? p.label.toUpperCase() : p.label;
}
const opsA: { make: (p: PA) => string } = { make: fA };
const opsB: { make: (p: PB) => string } = { make: fB };
const wideA: (p: PA, o: { upper: boolean }) => string = opsA.make;
const wideB: (p: PB, o: { upper: boolean }) => string = opsB.make;
console.log(wideA({ label: "aa" }, { upper: true }), wideB({ label: "bb", z: 1 }, { upper: true }));
