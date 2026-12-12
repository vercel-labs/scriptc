type Bag = { [key: string]: string };
type Pair = { kind: "pair"; value: number };
const bag: Bag = { x: "y", z: "w" };
function pick(which: boolean): Bag | Pair {
  return which ? bag : { kind: "pair", value: 1 };
}
const seen: unknown = pick(true);
bag.z = "changed";
console.log((seen as { z: string }).z, Object.keys(seen as object).sort().join(","));
console.log(JSON.stringify(pick(false)));
