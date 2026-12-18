// A dictionary conversion captures every own key for keyed reads; typed
// JSON serialization still follows Object.keys and skips the ones the
// source held non-enumerable.
import { make } from "./hidden.mjs";
const rec: Record<string, string> = make();
console.log(JSON.stringify(rec));
console.log(Object.keys(rec).join(","));
console.log(rec["secret"]);
