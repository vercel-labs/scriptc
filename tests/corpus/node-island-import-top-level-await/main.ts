// @requires-libnode
// An ES module program statically imports a Node island package whose ES
// module graph awaits at its top level. Node links such a graph
// asynchronously: the module's body starts only after the island has
// evaluated, while a synchronous require(esm) of the same graph throws
// ERR_REQUIRE_ASYNC_MODULE. The named, namespace and default bindings are
// the island module's own live exports.
import greet, { ready, order, bump, count, loadPart } from "asyncisland";
import * as ns from "asyncisland";
import { reexportedReady, reexportedOrder } from "./reexport.js";

console.log("body", ready, order.join(","), greet("main"), count);
bump();
bump();
console.log("live", count, ns.count, ns.order === order);
console.log("reexport", reexportedReady, reexportedOrder.join(","));

async function main(): Promise<void> {
  console.log("part", await loadPart("a"));
}
void main();
