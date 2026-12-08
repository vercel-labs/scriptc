// UnorderedMap has no insertion order, so every order-observing read is
// refused: forEach, the iterator adapters, for-of and spread.
import { UnorderedMap } from "@scriptc/experimental";

const m = new UnorderedMap<number, number>();
m.set(1, 10);
m.forEach((value, key) => console.log(key, value));
for (const value of m.values()) console.log(value);
for (const [key, value] of m) console.log(key, value);
console.log([...m.keys()]);
