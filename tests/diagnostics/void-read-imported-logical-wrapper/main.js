// An imported wrapper declared to return void, used from unchecked JavaScript as
// a discarded logical statement: its left call decides whether grant() runs.
import { deny } from "./wrap.ts";
function grant() { console.log("granted"); }
const req = () => true;
deny(req) || grant();
console.log("done");
