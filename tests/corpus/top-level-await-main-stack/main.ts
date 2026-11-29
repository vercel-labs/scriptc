// A top-level-await module: its whole synchronous import graph, this module's
// evaluation included, runs on the main thread's stack. Node runs the same
// chain on its main stack.
import { down } from "./deep.ts";

const value = down(2000);
await Promise.resolve();
console.log("ok", value);
