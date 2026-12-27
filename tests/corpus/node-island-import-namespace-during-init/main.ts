// @requires-libnode
// A program dependency that is still initializing reads an imported island
// binding after the island has finished evaluating. Node's live binding
// holds the namespace by then, so the read answers the exported value; the
// namespace must be published when the island settles, not only when the
// importing module's own awaits reach it.
import { early, loadPart } from "aisle";
import "./e.ts";

export function readEarly(): string {
  return early;
}

console.log("main", early);

async function main(): Promise<void> {
  console.log("part", await loadPart("a"));
}
void main();
