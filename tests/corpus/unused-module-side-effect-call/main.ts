// A top-level call that may have effects keeps its module's initializer:
// Node prints the helper's line before main's.
import { used } from "./barrel.ts";

console.log(used());
