// Flattening a value-or-array union holds tuple arms whose fields can be
// undefined. Each field appends at its own index, and a field whose stored
// union carries an undefined arm must keep that arm through the store.
type Pair = [string, number | undefined];
type Mixed = [string | undefined, string[]];

const pairs: (Pair | string)[] = ["a", ["b", 1], ["c", undefined]];
console.log(JSON.stringify(pairs.flat()));

const mixed: (Mixed | string[])[] = [["d", ["e", "f"]], [undefined, ["g"]]];
console.log(JSON.stringify(mixed.flat()));

const nested: (Pair | Pair[])[] = [[["h", 2]], [["i", undefined], ["j", 3]]];
console.log(JSON.stringify(nested.flat()));
console.log(JSON.stringify(nested.flat(2)));

// A plain tuple of defined fields is unchanged.
const plain: ([string, number] | string)[] = ["k", ["l", 4]];
console.log(JSON.stringify(plain.flat()));
