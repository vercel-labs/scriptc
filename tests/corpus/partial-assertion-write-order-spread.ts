// A partial assertion starts as an empty object; the writes that complete it
// create its keys in write order, as Node does, and a spread copies that
// order rather than the asserted type's declaration order.
type Key = "alpha" | "beta";
type Row = Record<Key, number>;

const row = {} as Row;
row.beta = 2;
row.alpha = 1;

const copy = { ...row };
console.log(JSON.stringify(row));
console.log(JSON.stringify(copy));
console.log(Object.keys(row).join(","));
console.log(Object.keys(copy).join(","));
console.log(Object.values(copy).join(","));

// A key the literal writes keeps its position, and the keys later writes add
// follow it.
const started = { beta: 4 } as Row;
started.alpha = 3;
console.log(JSON.stringify({ ...started }));
console.log(Object.keys(started).join(","));
export {};
