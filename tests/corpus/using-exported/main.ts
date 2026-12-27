import { acquired, first, renamed } from "./resources.ts";
import fallback from "./default-export.ts";
import { droppedName, held } from "./await-export.ts";
import { unlistedName } from "./type-export.ts";

console.log("main resources: " + first.name + "/" + renamed.name + "/" + acquired());
console.log("main default: " + fallback.name);
console.log("main await: " + held.name + "/" + droppedName());
console.log("main type export: " + unlistedName());
console.log("main end");
