// `export * as ns from "./impl.js"` re-exports the module namespace object
// under a name, as Node does for both a static and a dynamic import.
import { ns } from "./deps/ns.js";

console.log(ns.part(), typeof ns.part);

const dynamic = await import("./deps/ns.js");

console.log(dynamic.ns.part(), typeof dynamic.ns.part);
