// A stream hook defined non-writable and non-configurable refuses a later
// assignment (strict-mode TypeError) and keeps its value.
import { Writable } from "node:stream";

const w: any = new Writable({ write(_c: any, _e: any, cb: any) { cb(); } });
const good = function (cb: any) { cb(); };
Object.defineProperty(w, "_final", { value: good, writable: false, configurable: false });
let threw = false;
try {
  w["_final"] = function (cb: any) { cb(); };
} catch {
  threw = true;
}
console.log("kept=" + (w["_final"] === good) + " threw=" + threw);
