// A Proxy over an array is refused at compile time (SC1090: "a Proxy over a
// class instance or an array is not supported yet"), so the proxy route a
// pfx option can take is a proxy value whose String() conversion throws
// through its trap. Node's `name += pfx` throws there too, and the key stops
// with the same catchable error.
import * as https from "node:https";

const agent = new https.Agent();
const handler: any = {
  get(target: any, key: string | symbol) {
    if (key === "toString") throw new Error("proxy pfx toString");
    return Reflect.get(target, key);
  },
};
const proxyValue: any = new Proxy({}, handler);
try {
  console.log("proxy", JSON.stringify(agent.getName({ host: "h", port: 443, pfx: proxyValue })));
} catch (error) {
  console.log("proxy caught", (error as Error).name + ": " + (error as Error).message);
}
