// A JavaScript builtin alias is a compile-time call target and, for a member
// with a function value, the same value a TypeScript alias answers: extname
// has one, so the escaping read is static. Members without a value keep
// their named fence.
import { extname } from "node:path";

const ext = extname;
console.log(ext("/tmp/example.ts"));
console.log(ext);
