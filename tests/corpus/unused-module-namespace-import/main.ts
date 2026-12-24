// A namespace import reads the module the ordinary way; the module's
// top-level state stays alive.
import * as ns from "./state.ts";

console.log(ns.read());
