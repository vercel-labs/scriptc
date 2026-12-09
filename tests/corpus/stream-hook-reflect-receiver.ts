// Reflect.get(w, "_write", receiver) runs a defined hook accessor with the
// supplied receiver as `this`, not the capsule the property was defined on.
import { Writable } from "node:stream";

const w: any = new Writable({ write(_c: any, _e: any, cb: any) { cb(); } });
const receiver: any = { marker: 1 };
let honored = false;
Object.defineProperty(w, "_write", {
  configurable: true,
  get(this: any) {
    honored = this === receiver;
    return function (_c: any, _e: any, cb: any) { cb(); };
  },
});
Reflect.get(w, "_write", receiver);
console.log("receiverHonored=" + honored);
