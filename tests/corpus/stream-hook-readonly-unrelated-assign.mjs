// An unrelated Object.assign must not re-write a read-only hook: touching
// it would throw where Node leaves it alone.
import { Writable } from "node:stream";

const w = new Writable({ write(_c, _e, cb) { cb(); } });
const seeded = function (_c, _e, cb) { cb(); };
const readOnly = function (_c, _e, cb) { cb(); };
Object.assign(w, { _flush: seeded });
Object.defineProperty(w, "_flush", { value: readOnly, writable: false, configurable: false });
let threw = false;
try {
  Object.assign(w, { unrelated: 1 });
} catch {
  threw = true;
}
console.log("threw=" + threw, "flushKept=" + (w._flush === readOnly));
