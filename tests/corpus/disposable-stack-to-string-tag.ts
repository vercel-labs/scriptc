// DisposableStack carries Symbol.toStringTag on its prototype, so an instance
// answers "DisposableStack" for the tag read, Object.prototype.toString and
// String(), and Symbol.dispose is the same function as dispose. A disposed
// stack keeps its tag. Node.js prints the same.
const stack = new DisposableStack();
console.log("tag:", stack[Symbol.toStringTag]);
console.log("toString:", Object.prototype.toString.call(stack));
console.log("String:", String(stack));
console.log("dispose identity:", stack[Symbol.dispose] === stack.dispose);
const disposed = new DisposableStack();
disposed.dispose();
console.log("disposed tag:", disposed[Symbol.toStringTag]);
console.log("disposed toString:", Object.prototype.toString.call(disposed));
