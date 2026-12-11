// An index-signature read can be missing even when the checker types the
// index value as string | number. A NEGATIVE guard accepts undefined, so the
// use sees undefined exactly as Node does (noUncheckedIndexedAccess's
// answer); only a guard that proves the read present may drop the arm.
type Field = { [key: string]: string | number };
const bag: Field = {};
bag.present = "text";
bag.count = 7;

if (typeof bag.missing !== "number") {
  console.log("typeof:", typeof bag.missing, `${bag.missing}`);
}
if (bag.other !== 3) {
  console.log("ne:", typeof bag.other, `${bag.other}`);
}
if (typeof bag["bracket"] !== "number") {
  console.log("bracket:", typeof bag["bracket"], `${bag["bracket"]}`);
}

if (typeof bag.present === "string") console.log("present:", bag.present.toUpperCase());
if (bag.count === 7) console.log("count:", bag.count + 1);

function size(fields: Field): number {
  if (typeof fields.size !== "number") throw new Error("size");
  return fields.size + 1;
}
console.log("size:", size({ size: 41 }));
try {
  size({});
} catch (error) {
  console.log("threw:", (error as Error).message);
}
