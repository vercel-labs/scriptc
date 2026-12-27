// Array.prototype callbacks over a dynamic array re-check each index when
// its turn comes: a `delete` inside the callback takes that index out of the
// HasProperty family (map leaves it a hole), while reduce folds only the
// elements still there, and find/findIndex still read the missing index as
// undefined.
function parsed(text: string): any {
  return JSON.parse(text);
}

// reduce: the index deleted during the first callback leaves the fold.
const forReduce = parsed("[10,20,30]");
const reduceLog: string[] = [];
const reduced = forReduce.reduce((acc: number, value: any, index: number) => {
  reduceLog.push(index + ":" + String(value));
  if (index === 0) delete forReduce[1];
  return acc + value;
}, 0);
console.log("reduce", reduced, reduceLog.join(","));

// reduceRight: the same from the other end.
const forReduceRight = parsed("[10,20,30]");
const rightLog: string[] = [];
const reducedRight = forReduceRight.reduceRight((acc: number, value: any, index: number) => {
  rightLog.push(index + ":" + String(value));
  if (index === 2) delete forReduceRight[1];
  return acc + value;
}, 0);
console.log("reduce-right", reducedRight, rightLog.join(","));

// reduce with no initial value: a deleted index is neither a seed nor a step.
const forSeed = parsed("[10,20,30]");
const seeded = forSeed.reduce((acc: number, value: any, index: number) => {
  if (index === 0) delete forSeed[1];
  return acc + value;
});
console.log("reduce-seed", seeded);

// map: the skipped index stays a hole, so the result keeps the snapshot's
// length without an element at 1.
const forMap = parsed("[10,20,30]");
const mapped = forMap.map((value: any, index: number) => {
  if (index === 0) delete forMap[1];
  return value * 2;
});
console.log("map", JSON.stringify(mapped), mapped.length, 1 in mapped, Object.keys(mapped).join(","));

// forEach visits the indexes that are still present, and their values.
const forEachSeen: string[] = [];
const forEach = parsed("[10,20,30]");
forEach.forEach((value: any, index: number) => {
  forEachSeen.push(index + ":" + String(value));
  if (index === 0) delete forEach[2];
});
console.log("forEach", forEachSeen.join(","));

// filter and its truthiness siblings skip the deleted index too.
const forFilter = parsed("[10,20,30]");
const kept = forFilter.filter((value: any, index: number) => {
  if (index === 0) delete forFilter[1];
  return value > 10;
});
console.log("filter", JSON.stringify(kept));

const forSome = parsed("[10,20,30]");
const some = forSome.some((value: any, index: number) => {
  if (index === 0) delete forSome[1];
  return index === 2;
});
console.log("some", some);

const forEvery = parsed("[10,20,30]");
const every = forEvery.every((value: any, index: number) => {
  if (index === 0) delete forEvery[1];
  return typeof value === "number";
});
console.log("every", every);

// find and findIndex read every index the snapshot holds, so the deleted one
// reads as undefined and is still visited.
const forFind = parsed("[10,20,30]");
const findLog: string[] = [];
const found = forFind.find((value: any, index: number) => {
  findLog.push(index + ":" + String(value));
  if (index === 0) delete forFind[1];
  return index === 1;
});
console.log("find", String(found), findLog.join(","));

const forFindIndex = parsed("[10,20,30]");
const findIndex = forFindIndex.findIndex((value: any, index: number) => {
  if (index === 0) delete forFindIndex[1];
  return value === undefined;
});
console.log("findIndex", findIndex);

// The reverse reads keep visiting the deleted index and answer it undefined.
const forFindLastIndex = parsed("[10,20,30]");
const findLastIndex = forFindLastIndex.findLastIndex((value: any, index: number) => {
  if (index === 2) delete forFindLastIndex[1];
  return value === undefined;
});
console.log("findLastIndex", findLastIndex);
