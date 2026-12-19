/* A unit-valued (undefined or null) argument prints its own name, and Node
 * still evaluates the expression that produced it: `inspect((f(), undefined))`
 * runs `f`. The console and format surfaces that bake that text — util.inspect,
 * util.format's %s and %j — keep the evaluation in front of it, the rule the
 * %d/%i/%f conversions already follow, and drop it only for a read with no
 * effects (a literal, or a plain variable). */
import { format, inspect } from "node:util";

let hits = 0;

function noteUndefined(): undefined {
  hits += 1;
  return undefined;
}

function noteNull(): null {
  hits += 1;
  return null;
}

console.log(JSON.stringify(inspect((noteUndefined(), undefined))));
console.log(JSON.stringify(format("%s", (noteUndefined(), undefined))));
console.log(JSON.stringify(format("%j", (noteUndefined(), undefined))));
console.log(JSON.stringify(inspect(void noteUndefined())));
console.log(JSON.stringify(inspect((noteNull(), null))));
console.log(JSON.stringify(format("%s", (noteNull(), null))));
console.log(hits);

// A literal or a plain read carries no effects, so the baked text stands alone.
const nothing: undefined = undefined;
const none: null = null;
console.log(inspect(undefined), inspect(null), inspect(nothing), inspect(none));
console.log(format("%s|%s|%s|%s", undefined, null, nothing, none));
console.log(format("%j", undefined));
