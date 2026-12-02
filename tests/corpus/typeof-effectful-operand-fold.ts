// `typeof value === "lit"` over a union operand whose arms all answer the
// same way folds to the answer — but JavaScript still evaluates the operand
// first: a call runs, a getter fires, a throwing read throws.
type Shape = { kind: "a"; n: number } | { kind: "b"; s: string };

let calls = 0;
function make(kind: "a" | "b"): Shape {
  calls++;
  return kind === "a" ? { kind: "a", n: 1 } : { kind: "b", s: "x" };
}

console.log(typeof make("a") === "string", calls);
console.log(typeof make("b") !== "object", calls);

// A throwing read still throws, and only once.
const box = {
  get value(): Shape {
    calls++;
    throw new Error("read");
  },
};
try {
  console.log(typeof box.value === "string");
} catch (error) {
  console.log((error as Error).message, calls);
}

// The operand's own answer is not the constant's: a narrowed union with
// several matching arms keeps its tag test and does not run twice.
const plain = make("a");
console.log(typeof plain === "object", calls);
