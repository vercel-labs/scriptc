import { openAsBlob } from "node:fs";
import { getPackedSettings } from "node:http2";
import { performance } from "node:perf_hooks";

class Marker {}

const pair: any = Proxy.revocable({}, {});
pair.revoke();
const revoked: any = pair.proxy;

try {
  console.log("instanceof", revoked instanceof Marker);
} catch (error: any) {
  console.log("instanceof", error.name + ": " + error.message);
}
try {
  openAsBlob("package.json", revoked);
} catch (error: any) {
  console.log("blob", error.name + ": " + error.message);
}
try {
  performance.mark("probe", revoked);
} catch (error: any) {
  console.log("mark", error.name + ": " + error.message);
}
try {
  getPackedSettings(revoked);
} catch (error: any) {
  console.log("http2", error.name + ": " + error.message);
}
