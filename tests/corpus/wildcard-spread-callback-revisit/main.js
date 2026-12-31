// @ts-check
// A callback kept in a Map and handed to a package as a spread element: the
// package calls it and replaces the method of the instance it answers. The
// callback's type is met once before the spread (building the Map), so the
// spread's escape walk must visit its return type even though the type is
// already known. The later direct call must reach the replacement (Node
// throws).
import { wrap } from "stub-revisit";

class Service {
  m7() {
    return "plain";
  }
}

const service = new Service();
const bag = new Map([["cb", () => service]]);
const cb = bag.get("cb");
if (cb) wrap(...[cb, "m7"]);
try {
  service.m7();
  console.log("plain");
} catch (err) {
  console.log("denied");
}
