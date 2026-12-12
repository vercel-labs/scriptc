// A hook replaced on the instance runs with the stream as `this`, for both a
// writable hook and the finalization hook.
import { Writable } from "node:stream";

const w = new Writable({ write(_c, _e, cb) { cb(); } });
let writeThis = null;
let finalThis = null;
w._write = function (_chunk, _enc, cb) { writeThis = this; cb(); };
w._final = function (cb) { finalThis = this; cb(); };
w.write("x");
w.end(() => console.log("writeThisIsStream=" + (writeThis === w) + " finalThisIsStream=" + (finalThis === w)));
