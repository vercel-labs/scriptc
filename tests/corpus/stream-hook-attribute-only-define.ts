// An attribute-only defineProperty changes a hook's attributes and keeps its
// value; a new property with no value holds undefined.
import { Writable } from "node:stream";

const w: any = new Writable({ write(_c: any, _e: any, cb: any) { cb(); } });
const good = function (cb: any) { cb(); };
Object.defineProperty(w, "_final", { value: good, writable: true, configurable: true });
Object.defineProperty(w, "_final", { writable: false, configurable: false });
console.log("kept=" + (w["_final"] === good));
