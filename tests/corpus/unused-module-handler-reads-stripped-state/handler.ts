import { on } from "./server.ts";

const data = [1, 2, 3];

// Registered at module load and called after every module has evaluated: it
// still reads `data`, so the strip may not drop the array's initialization.
on(() => data[0]! + 41);
console.log("handler");
