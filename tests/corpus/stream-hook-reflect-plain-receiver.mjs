// Reflect.set with a distinct plain receiver writes only the receiver; the
// target stream's replacement hook must stay in place.
import { Writable } from "node:stream";

const target = new Writable({ write(_c, _e, cb) { cb(); } });
let targetThis = null;
const seeded = function (_c, _e, cb) { console.log("seeded ran"); cb(); };
const replacement = function (_c, _e, cb) { targetThis = this; console.log("replacement ran"); cb(); };
const forReceiver = function (_c, _e, cb) { cb(); };

Object.assign(target, { _write: seeded });
target._write = replacement;
const receiver = {};
Reflect.set(target, "_write", forReceiver, receiver);
target.write("x", () =>
  console.log(
    "thisIsTarget=" + (targetThis === target),
    "targetKept=" + (target._write === replacement),
    "receiverGot=" + (receiver._write === forReceiver),
  ),
);
