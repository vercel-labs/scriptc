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

// The same failing render 200 times: every entry the render took is released
// when the comparator throws, so the sanitized lane sees no growth. A render
// that released only the entries after the failing one would lose the two
// entries it had already taken each time.
let thrown = 0;
for (let i = 0; i < 200; i++) {
  try {
    inspect(new Map([["b", 1], ["a", 2]]), { sorted: thrower });
  } catch {
    thrown++;
  }
}
console.log("map repeated", thrown);
