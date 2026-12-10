// Replacing a hook through the view path that seeded a cached view, then
// replacing it directly, must survive a later Object.assign of an unrelated
// key: the unrelated write must not replay the stale cached hook.
import { Writable } from "node:stream";

const w = new Writable({ write(_c, _e, cb) { cb(); } });
let seen = null;
const seeded = function (_c, _e, cb) {
  console.log("seeded ran");
  cb();
};
const replacement = function (_c, _e, cb) {
  seen = this;
  console.log("replacement ran");
  cb();
};
Object.assign(w, { _write: seeded });
w._write = replacement;
Object.assign(w, { unrelated: 1 });
w.write("x", () =>
  console.log("thisIsStream=" + (seen === w), "hookKept=" + (w._write === replacement)),
);
