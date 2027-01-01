/* A user-supplied `sorted` comparator that throws while the value is an
 * object nested inside an array. The element's own render aborts with the
 * exception pending; the array path must not pass that NULL entry on, and
 * the program's try/catch must catch the comparator's error, as Node
 * rethrows it. */
import { inspect } from "node:util";

const sorted = (): number => {
  throw new Error("boom from the comparator");
};
const value = [{ a: 1, b: 2 }];

try {
  console.log(inspect(value, { sorted } as never));
  console.log("no throw");
} catch (error) {
  console.log("caught:", (error as Error).message);
}
