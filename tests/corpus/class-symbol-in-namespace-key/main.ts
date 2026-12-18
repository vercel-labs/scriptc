// @transform-types
// A symbol key reached through a module namespace and a call receiver: the
// check folds the member's presence, but Node still evaluates the key
// expression first, so the call runs (and a throw there happens first).
import * as ns from "./lib.ts";
class C {
  [Symbol.for("k")](): string {
    return "m";
  }
}
const c = new C();
let checks = 0;
const getNs = (): typeof ns => {
  checks += 1;
  return ns;
};
console.log(getNs().K in c, checks);
