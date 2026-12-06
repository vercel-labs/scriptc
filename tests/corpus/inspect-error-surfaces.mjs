// util.inspect and the console channels render errors the way Node's
// formatError does: `Name: message` plus the captured frames, bracketed
// when the stack has none, own properties in a trailing block, and `cause`
// and AggregateError's `errors` through the same renderer.
import { format, inspect } from "node:util";

Error.stackTraceLimit = 0;
const bare = new Error("bare");
console.log("format", JSON.stringify(format(bare)));
console.log("inspect", JSON.stringify(inspect(bare)));
const outer = new Error("outer", { cause: new Error("inner") });
console.log("cause", JSON.stringify(inspect(outer)));
const aggregate = new AggregateError([new Error("one"), new TypeError("two")], "agg");
console.log("aggregate", JSON.stringify(inspect(aggregate)));

// With frames: the heading and the frame lines.
Error.stackTraceLimit = 10;
const fresh = new Error("fresh");
console.log("fresh", JSON.stringify(inspect(fresh).split("\n")[0]), inspect(fresh).includes("\n    at "));
async function across() {
  try {
    throw new RangeError("across");
  } catch (error) {
    await null;
    return error;
  }
}
const thrown = await across();
console.log("across", JSON.stringify(inspect(thrown).split("\n")[0]), inspect(thrown).includes("\n    at "));

// %o renders with showHidden and %s inspects an object argument; an error
// keeps its frames through both, as it does through inspect.
const shown = format("%o", fresh);
console.log("o", JSON.stringify(shown.split("\n")[0]), shown.includes("\n    at "));
const shownS = format("%s", fresh);
console.log("s", JSON.stringify(shownS.split("\n")[0]), shownS.includes("\n    at "));

// The console channels' exact text for an error whose stack has no frames.
const cleared = new Error("cleared");
cleared.stack = "";
console.log(cleared);
console.error(cleared);
