// util.inspect with sorted set to a comparator: the comparator runs on the
// rendered entries, and one that throws propagates the exception out of the
// inspect call. The array case sorts a nested object's entries, and the Map
// case sorts the collection's own entries.
import { inspect } from "node:util";

function thrower(): number {
  throw new Error("boom");
}

try {
  console.log("object ok", inspect({ b: 1, a: 2 }, { sorted: thrower }));
} catch (error) {
  console.log("object caught", (error as Error).message);
}

try {
  console.log("array ok", inspect([{ b: 1, a: 2 }], { sorted: thrower }));
} catch (error) {
  console.log("array caught", (error as Error).message);
}

try {
  console.log("map ok", inspect(new Map([["b", 1], ["a", 2]]), { sorted: thrower }));
} catch (error) {
  console.log("map caught", (error as Error).message);
}
