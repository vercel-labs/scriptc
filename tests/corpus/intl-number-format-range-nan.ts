// @requires-icu
// formatRange and formatRangeToParts reject a NaN side with Node's
// RangeError ("Invalid start : NaN" / "Invalid end : NaN"); a finite range
// still formats.
const formatter = new Intl.NumberFormat("en-US");
const attempt = (f: () => unknown) => {
  try {
    return JSON.stringify(f());
  } catch (error) {
    return `${(error as Error).name}: ${(error as Error).message}`;
  }
};
console.log("startNaN", attempt(() => formatter.formatRange(NaN, 5)));
console.log("endNaN", attempt(() => formatter.formatRange(5, NaN)));
console.log("partsStartNaN", attempt(() => formatter.formatRangeToParts(NaN, 5)));
console.log("partsEndNaN", attempt(() => formatter.formatRangeToParts(5, NaN)));
console.log("fine", attempt(() => formatter.formatRange(3, 5)), attempt(() => formatter.formatRangeToParts(3, 5)));
