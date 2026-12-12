// util.format's %s takes String(arg) for an object with a Symbol.toPrimitive
// hook and calls it with hint "string", ahead of any toString. An Error
// subclass has no ToPrimitive dispatch to lower to, so a %s of one that may
// reach the hook is refused by name instead of inspecting it or calling its
// toString.
import { format } from "node:util";

class HookOnly extends Error {
  [Symbol.toPrimitive](hint: string): string {
    return `hook:${hint}`;
  }
}

class Both extends Error {
  [Symbol.toPrimitive](hint: string): string {
    return `hook:${hint}`;
  }
  override toString(): string {
    return "BOTH";
  }
}

class InheritsHook extends HookOnly {
  override toString(): string {
    return "CHILD";
  }
}

console.log(format("%s", new HookOnly("a")));
console.log(format("%s", new Both("b")));
console.log("%s", new InheritsHook("c"));
