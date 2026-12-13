// A TypeScript target ignores the attribute value under Node's type
// stripping: the import loads and runs.
import {} from "./other.ts" with { type: "css" };

console.log("ok");
