/* A user-supplied `sorted` comparator that throws while the value is a Map, a
 * Set, or one of their iterators whose keys and members are objects. Each
 * entry's own render aborts and answers NULL; every container path must stop
 * there and let the program's try/catch see the comparator's error, as Node
 * rethrows it. */
import { inspect } from "node:util";

const sorted = (): number => {
  throw new Error("boom from the comparator");
};

function attempt(label: string, value: unknown): void {
  try {
    console.log(label, inspect(value, { sorted } as never));
    console.log(label, "no throw");
  } catch (error) {
    console.log(label, "caught:", (error as Error).message);
  }
}

attempt("map", new Map([[{ b: 1, a: 2 }, { d: 1, c: 2 }]]));
attempt("set", new Set([{ b: 1, a: 2 }]));
attempt("entries", new Map([[{ b: 1, a: 2 }, { d: 1, c: 2 }]]).entries());
attempt("iterator", new Set([{ b: 1, a: 2 }]).values());
