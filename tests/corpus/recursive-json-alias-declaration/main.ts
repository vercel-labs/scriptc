// A recursive JSON alias declared in a .d.ts, whose object arm's index value
// spells the alias again with `| undefined`: the two unions recurse into
// each other. The compiler used to leave an arm-less union behind (SC9001);
// the values now compile and behave as under Node.
import type { JSONObject, JSONValue } from "./types.js";

const v: JSONValue = { a: [1, "x"], b: null };
console.log(JSON.stringify(v));
function f(x: unknown): JSONValue {
  return x as JSONValue;
}
console.log(JSON.stringify(f({ c: true, d: [false, { e: "deep" }] })));
const o: JSONObject = { skip: undefined, keep: 1 };
console.log(JSON.stringify(o), Object.keys(o).join(","));
const list: JSONValue = [1, "two", null, { three: [3] }];
console.log(Array.isArray(list), JSON.stringify(list));
