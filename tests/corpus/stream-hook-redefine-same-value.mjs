import { Writable } from "node:stream";
const w = new Writable({ write(_c, _e, cb) { cb(); } });
Object.defineProperty(w, "_flush", { value: "same-value", writable: false, configurable: false });
let threwSame = false;
try { Object.defineProperty(w, "_flush", { value: "same-value" }); } catch { threwSame = true; }
let threwDifferent = false;
try { Object.defineProperty(w, "_flush", { value: "other-value" }); } catch { threwDifferent = true; }
console.log("sameAccepted=" + !threwSame + " differentRefused=" + threwDifferent + " kept=" + (w._flush === "same-value"));
