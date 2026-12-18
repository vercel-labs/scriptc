// A self-recursive record whose prototype the program replaces: the record
// carries a hidden [Prototype] slot, and its teardown segments (the `next`
// field is its own type). The prototype slot is released before the block is
// freed, and the segmented teardown ends its function with `ret`.
type Node = { next: Node | null; tag: number };

const a: Node = { next: null, tag: 1 };
Object.setPrototypeOf(a, { x: 1 });

const b: Node = { next: a, tag: 2 };
console.log(Object.getPrototypeOf(b) === Object.prototype, b.next !== null);
