// @exit: 1
// Node's type-stripping loader ignores attribute VALUES on a TypeScript
// target but still refuses an attribute name it does not know.
import {} from "./other.ts" with { foo: "bar" };

console.log("never");
