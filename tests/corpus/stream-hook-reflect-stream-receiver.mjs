// The same with a stream receiver: the receiver's hook is the one written.
import { Writable } from "node:stream";

const target = new Writable({ write(_c, _e, cb) { cb(); } });
const receiver = new Writable({ write(_c, _e, cb) { cb(); } });
let targetThis = null;
let receiverThis = null;
const seeded = function (_c, _e, cb) { console.log("seeded ran"); cb(); };
const replacement = function (_c, _e, cb) { targetThis = this; console.log("replacement ran"); cb(); };
const forReceiver = function (_c, _e, cb) { receiverThis = this; cb(); };

Object.assign(target, { _write: seeded });
target._write = replacement;
Reflect.set(target, "_write", forReceiver, receiver);
target.write("x", () => {
  receiver.write("y", () =>
    console.log(
      "thisIsTarget=" + (targetThis === target),
      "targetKept=" + (target._write === replacement),
      "receiverHook=" + (receiver._write === forReceiver),
      "receiverThis=" + (receiverThis === receiver),
    ),
  );
});
