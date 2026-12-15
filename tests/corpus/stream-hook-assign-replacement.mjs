import { Writable } from "node:stream";
const w = new Writable({ write(_c, _e, cb) { cb(); } });
let seen = null;
const fn = function (_c, _e, cb) { seen = this; cb(); };
Object.assign(w, { _write: fn });
w.write("x", () => console.log("same=" + (seen === w)));
