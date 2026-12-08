// An UnorderedMap cannot cross into a checked-dynamic value: its storage is
// not an ordered Map to copy.
import { UnorderedMap } from "@scriptc/experimental";

const m = new UnorderedMap<number, number>();
m.set(1, 2);
const boxed: unknown = m;
console.log(boxed === undefined);
