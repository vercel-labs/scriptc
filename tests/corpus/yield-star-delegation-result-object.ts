// `yield*` hands the delegate's IteratorResult through unchanged
// (ECMA-262 15.5.5): a consumer's next(v) or return(v) answers with the
// delegate's own step object — same identity, extra properties included —
// not a fresh { value, done } rebuilt from it. Each delegate below tags its
// steps and keeps the object it answered, so `step === delegate.last` is
// observable, and the steps carry an `extra` field a rebuilt record would
// not have.
class Tagged {
  private count = 0;
  /** The step object the delegate answered last. */
  last: any = null;
  next(): any {
    this.count += 1;
    const step: any = { value: this.count, done: this.count > 2, extra: "tag-" + this.count };
    this.last = step;
    return step;
  }
  [Symbol.iterator]() {
    return this;
  }
}

function* delegateTo(source: any): Generator<number, unknown, unknown> {
  return yield* source;
}

const tagged = new Tagged();
const it: any = delegateTo(tagged);
for (let i = 0; i < 2; i++) {
  const step: any = it.next();
  console.log(
    "step",
    step.value,
    "same:",
    step === tagged.last,
    "extra:",
    step.extra,
    "done:",
    step.done,
  );
}
// The completing step ends the delegation, so the generator answers its own
// completion object: the delegate's completion value, done, and no `extra`.
const completion: any = it.next();
console.log(
  "done",
  completion.value,
  "same:",
  completion === tagged.last,
  "extra:",
  completion.extra,
  "done:",
  completion.done,
);
console.log("after done:", it.next().done, it.next().done);

// A return(v) that arrives while delegated reaches the delegate's return(),
// and its answer decides: done completes the generator with the delegate's
// completion value; a done: false step keeps the delegation running and is
// itself the answer to return(v).
class Closing {
  last: any = null;
  next(): any {
    this.last = { value: 1, done: false, extra: "next" };
    return this.last;
  }
  return(value: number): any {
    this.last =
      value > 100
        ? { value: 102, done: false, extra: "kept" }
        : { value: 77, done: true, extra: "closed" };
    return this.last;
  }
  [Symbol.iterator]() {
    return this;
  }
}

const closing = new Closing();
const closed: any = delegateTo(closing);
console.log("closed first", closed.next().value);
const completed: any = closed.return(5);
console.log(
  "closed return",
  completed.value,
  "same:",
  completed === closing.last,
  "extra:",
  completed.extra,
  "done:",
  completed.done,
);

const keeping = new Closing();
const kept: any = delegateTo(keeping);
console.log("kept first", kept.next().value);
const answered: any = kept.return(102);
console.log(
  "kept return",
  answered.value,
  "same:",
  answered === keeping.last,
  "extra:",
  answered.extra,
  "done:",
  answered.done,
);
// The delegation kept running after that return: the next step is the
// delegate's next() again.
console.log("kept next", kept.next().value);

// A delegate with no return() of its own completes the generator with the
// consumer's return value.
const bare = {
  next: () => ({ value: 9, done: false }),
  [Symbol.iterator]() {
    return this;
  },
} as any;
const bareIt: any = delegateTo(bare);
console.log("bare first", bareIt.next().value);
const bareDone: any = bareIt.return(11);
console.log("bare return", bareDone.value, "done:", bareDone.done);
