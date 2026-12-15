// An empty or attribute-only descriptor on a non-configurable accessor hook is
// a generic descriptor: it names no value and no accessor, so
// ValidateAndApplyPropertyDescriptor allows the redefinition, keeps the
// accessor, and only checks the attributes the descriptor actually names.
import { Writable } from "node:stream";

const w = new Writable({ write(_c, _e, cb) { cb(); } });
const get = () => "hook";
Object.defineProperty(w, "_flush", { get, configurable: false });
let threwEmpty = false;
try {
  Object.defineProperty(w, "_flush", {});
} catch {
  threwEmpty = true;
}
let threwKeptAttr = false;
try {
  Object.defineProperty(w, "_flush", { enumerable: false });
} catch {
  threwKeptAttr = true;
}
let threwChangedAttr = false;
try {
  Object.defineProperty(w, "_flush", { enumerable: true });
} catch {
  threwChangedAttr = true;
}
console.log(
  `emptyAccepted=${!threwEmpty} keptAttrAccepted=${!threwKeptAttr} changedAttrRefused=${threwChangedAttr} kept=${w._flush === "hook"}`,
);
