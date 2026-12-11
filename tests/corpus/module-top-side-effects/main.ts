// A module whose top level has an observable effect still runs, in Node's
// order, even when nothing reads its exports.
import { a } from "./barrel.ts";

console.log(a);
