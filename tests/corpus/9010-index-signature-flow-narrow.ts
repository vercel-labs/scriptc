type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
function afterThrow(items: { [key: string]: Json }[]): number {
  let sum = 0;
  for (const item of items) {
    const size = item.size;
    if (typeof size !== "number") throw new Error("size");
    sum += size;
  }
  return sum;
}
function afterContinue(items: { [key: string]: Json }[]): number {
  let sum = 0;
  for (const item of items) {
    const size = item.size;
    if (typeof size !== "number") continue;
    sum += size;
  }
  return sum;
}
function afterBreak(items: { [key: string]: Json }[]): number {
  let sum = 0;
  for (const item of items) {
    const size = item.size;
    if (typeof size !== "number") break;
    sum += size;
  }
  return sum;
}
function afterReturn(items: { [key: string]: Json }[]): number {
  let sum = 0;
  for (const item of items) {
    const { size } = item;
    if (typeof size !== "number") return sum;
    sum += size;
  }
  return sum;
}
const items = [{ size: 1 }, { size: "x" }, { size: 2.5 }];
console.log(afterContinue(items), afterBreak(items), afterReturn(items));
console.log(afterThrow([{ size: 1 }, { size: 2.5 }]));
