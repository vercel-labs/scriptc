// A class iterator's loop head assigns through a setter that throws:
// IteratorClose runs the iterator's return() before the throw propagates
// (Node's order), so the close must be visible on stderr before "caught".
class Numbers {
  [Symbol.iterator]() {
    let i = 0;
    return {
      next(): IteratorResult<number> {
        return i < 2
          ? { done: false, value: i++ }
          : { done: true, value: undefined as unknown as number };
      },
      return(): IteratorResult<number> {
        console.log("return");
        return { done: true, value: undefined as unknown as number };
      },
    };
  }
}
const target = {
  set p(value: number) {
    throw new Error(`setter ${value}`);
  },
};
try {
  for (target.p of new Numbers()) {
  }
} catch (error) {
  console.log("caught", (error as Error).message);
}
