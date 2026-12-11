// A call site passing a checked array element gives a declared `string`
// parameter an undefined arm at run time; `isBuiltin(request)` must lower
// that union and answer false for the missing arm, as Node does. In range,
// every call answers as Node does.
import { isBuiltin } from "node:module";

function declared(request: string): boolean {
  return isBuiltin(request);
}

const parts: string[] = ["node:fs", "not-a-builtin", "fs", "node:path"];

console.log(declared(parts[0]), declared(parts[1]), declared(parts[2]));
console.log(declared("node:url"), declared("url"), declared(""));

const arrow = (request: string) => isBuiltin(request);
console.log(arrow(parts[3]), arrow("path"));

function outer(): boolean {
  function nested(request: string): boolean {
    return isBuiltin(request);
  }
  return nested(parts[2]);
}
console.log(outer());

class Resolver {
  readonly prefix: string;
  constructor(prefix: string) {
    this.prefix = prefix;
  }
  accepts(request: string): boolean {
    return isBuiltin(request);
  }
  prefixed(request: string): boolean {
    return isBuiltin(`${this.prefix}${request}`);
  }
}
const resolver = new Resolver("node:");
console.log(resolver.accepts(parts[2]), resolver.accepts("zlib"), resolver.prefixed("fs"));
