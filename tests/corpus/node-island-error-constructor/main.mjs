// @requires-libnode
// `constructor` on an error island code threw answers the error's class in the
// island's realm: a built-in class, node:assert's AssertionError, a
// DOMException whose instance name is its code, and the program's own classes.
// A class that is not one of the standard errors must not answer Error.
import { requireModule } from "@scriptc/node";

const lib = requireModule("./lib.cjs");

function ctorName(error) {
  return error.constructor.name;
}

for (const kind of lib.kinds) {
  try {
    lib.throwKind(kind);
  } catch (error) {
    const parts = [
      kind,
      error.name,
      ctorName(error),
      error instanceof lib.IslandError,
      error instanceof Error,
    ];
    if (error.cause !== undefined) parts.push(`cause=${error.cause.name}/${ctorName(error.cause)}`);
    console.log(parts.join(" "));
  }
}

try {
  lib.throwKind("custom");
} catch (error) {
  console.log("custom identity", error.constructor === lib.IslandError, error.constructor === lib.Deep);
}
try {
  lib.throwKind("deep");
} catch (error) {
  console.log("deep identity", error.constructor === lib.IslandError, error.constructor === lib.Deep);
}
try {
  lib.throwKind("plainClass");
} catch (error) {
  console.log("plain class identity", error.constructor === lib.Plain, error.constructor === lib.IslandError);
}
