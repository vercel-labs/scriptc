// Node's type-stripping loader ignores import attributes on a TypeScript
// target, so this import runs as an ordinary module import: only JavaScript
// and JSON targets have their attributes validated.
import { value } from "./other.ts" with { type: "json" };

console.log(value);
