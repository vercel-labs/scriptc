// A program subclass thrown across a module boundary keeps its own fields
// when read through an `Error & { … }` assertion: Node reads the instance's
// field, not the runtime error's empty code slot.
import { X } from "./a.ts";

try {
  throw new X("m");
} catch (e) {
  console.log((e as Error & { code?: string }).code, (e as any).extra);
}
