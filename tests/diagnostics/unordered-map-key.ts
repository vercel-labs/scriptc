// A key the integer-range analysis cannot prove exact is refused: the flat
// table stores int64 keys, and a rounded key would address the wrong entry.
import { UnorderedMap } from "@scriptc/experimental";

function read(m: UnorderedMap<number, number>, key: number): number | undefined {
  return m.get(key);
}
console.log(read(new UnorderedMap<number, number>(), 1));
