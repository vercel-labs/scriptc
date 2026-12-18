// A non-null asserted dictionary read may still hold undefined. In a string
// slot that can hold it (string | undefined) the missing value passes
// through untouched, so the callee observes undefined as Node does. A plain
// string slot keeps the checked extraction that throws (0.5.1 behaviour)
// rather than receiving a NaN.
interface NumRec {
  [n: number]: string;
}
function take(s: string | undefined): void {
  console.log("take", s);
}
const raw: unknown = {};
const rec = raw as NumRec;
take(rec[5]!);
