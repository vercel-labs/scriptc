// String.raw stringifies a record substitution through the ToString path
// `String(x)` and `${x}` take, never a constant "[object Object]": a plain
// data record answers Object.prototype.toString, a null-prototype record (the
// Object.groupBy result) has no toString to call and throws ToPrimitive's
// TypeError, and a TextEncoder answers its Symbol.toStringTag. Node is the
// oracle.
const named = { name: "sam", count: 2 };
console.log(String.raw({ raw: ["<", ">"] }, named));
console.log(String.raw({ raw: ["a", "b"] }, { nested: { deep: true } }));

// An object literal typed with an index signature is still an ordinary
// object, so its ToString is the same text.
const counts: Record<string, number> = { a: 1 };
console.log(String.raw({ raw: ["{", "}"] }, counts));

// A record with no prototype has neither toString nor valueOf, so ToString
// throws Node's TypeError.
const grouped = Object.groupBy([1, 2, 3], (n): string => (n % 2 === 0 ? "even" : "odd"));
try {
  console.log(String.raw({ raw: ["<", ">"] }, grouped));
} catch (error) {
  console.log("grouped:", (error as Error).name, (error as Error).message);
}
const odd = grouped["odd"] ?? [];
const even = grouped["even"] ?? [];
console.log(odd.length, even.length);

// Node's segment loop stops after its last raw segment, so a substitution it
// never reaches is not converted at all: the groupBy record whose ToString
// throws still answers the segments, whether the template is written inline or
// read from a variable.
const single = Object.groupBy([1], (): string => "k");
console.log(String.raw({ raw: ["x"] }, single));
const oneSegment = { raw: ["y"] };
console.log(String.raw(oneSegment, single));

// A record converted from Object.create(null) keeps its null prototype, so
// the same ToString throws, while a plain object with the same shape prints
// "[object Object]".
const bare: Record<string, number> = Object.create(null);
bare.a = 1;
try {
  console.log(String.raw({ raw: ["<", ">"] }, bare));
} catch (error) {
  console.log("bare:", (error as Error).name, (error as Error).message);
}

// A TextEncoder is a record that answers its Symbol.toStringTag.
const encoder = new TextEncoder();
console.log(String.raw({ raw: ["[", "]"] }, encoder));
