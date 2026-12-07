// An ambient enum nested in a namespace describes a member of the runtime
// object the namespace's value is: the member read is an ordinary property
// read on that object, which Node evaluates, not a synthesized reference to
// the enum's name.
import { proto } from "./runtime.mjs";

console.log(proto.History.Kind.FULL);
console.log(proto.History.Kind.PARTIAL, proto["History"].Kind["FULL"]);

// A namespace that exists only as a declaration has no object to read; Node
// throws ReferenceError for the root name.
declare namespace OnlyDeclared {
  enum Kind {
    A = 1,
  }
}
try {
  console.log(OnlyDeclared.Kind.A);
} catch (error) {
  const err = error as Error;
  console.log(err.name + ": " + err.message);
}
