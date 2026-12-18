// A self-referential record whose prototype the program replaces: the cycle
// takes the segmented teardown with the record's hidden [Prototype] slot, and
// the prototype release belongs before the block is freed.
type Node = { value: string; next: Node | null };

const n: Node = { value: "x", next: null };
n.next = n;
Object.setPrototypeOf(n, { tag: "t" });
console.log(n.value, n.next === n);
