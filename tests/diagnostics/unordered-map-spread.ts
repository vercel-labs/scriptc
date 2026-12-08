// Spreading an UnorderedMap would observe its entries in order.
import { UnorderedMap } from "@scriptc/experimental";

const m = new UnorderedMap<number, string>();
m.set(1, "one");
const pairs = [...m];
console.log(pairs.length);
