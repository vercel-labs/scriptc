// module.isBuiltin answers false for every non-string value, as Node 24 does
// (checked against it): undefined, null, numbers, bigints, booleans, objects,
// arrays and functions never throw. A parameter declared `string` can still
// hold a missing element at run time, so the argument arrives as a widened
// union; the string arm checks the builtin table and every other arm is false.
import { isBuiltin } from "node:module";

function dynamic(value: any): boolean {
  return isBuiltin(value);
}

function declared(request: string): boolean {
  return isBuiltin(request);
}

const words: string[] = ["fs"];

console.log(dynamic(undefined), dynamic(null), dynamic(0), dynamic(NaN), dynamic(1n));
console.log(dynamic(true), dynamic(false), dynamic({}), dynamic(["fs"]), dynamic(function () {}));
console.log(dynamic("fs"), dynamic("node:fs"), dynamic("nope"), dynamic(""));
console.log(declared(words[0]), declared(words[9]));
