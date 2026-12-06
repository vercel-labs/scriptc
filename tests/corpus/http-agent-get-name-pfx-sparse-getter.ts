// A pfx array is read entry by entry, as Node's getName iterates it. A
// sparse array reads a hole through its prototype chain, so a getter there
// runs; when it throws, getName throws the same error the program catches
// instead of crashing. A dense array still answers Node's key after the
// failure.
import * as https from "node:https";

const agent = new https.Agent();
const proto: any = {};
Object.defineProperty(proto, "0", {
  configurable: true,
  get() {
    throw new Error("inherited array getter");
  },
});

const sparse: any = [, "x"];
Object.setPrototypeOf(sparse, proto);
try {
  console.log("pfx", JSON.stringify(agent.getName({ host: "h", port: 443, pfx: sparse })));
} catch (error) {
  console.log("pfx caught", (error as Error).name + ": " + (error as Error).message);
}
console.log("dense", JSON.stringify(agent.getName({ host: "h", port: 443, pfx: ["a", "b"] })));
