import { bVal, readA } from "./b.ts";
export var aVar = "ready";
export const { aDestruct } = { aDestruct: 99 };
console.log("from a:", bVal, readA());
