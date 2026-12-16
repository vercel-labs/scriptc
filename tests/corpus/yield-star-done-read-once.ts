// `yield*` reads a delegated step's `done` once, at the step that produced it:
// the delegating loop tests that one reading, so a `done` getter on a result
// runs once per step. A step a `return()` call answers with `{done: false}` is
// one step, and its getter still runs only once. Each getter below records
// what it answered, and the program prints those records, so a second reading
// of one step shows up as an extra entry (and, for the getter that answers
// differently the second time, as a different completion).

const trail: string[] = [];

function step(value: number, done: boolean): any {
  return {
    value,
    get done() {
      trail.push(`${value}:${done}`);
      return done;
    },
  };
}

function counter(limit: number): any {
  let index = 0;
  return {
    [Symbol.iterator]() {
      return this;
    },
    next() {
      index++;
      return index <= limit ? step(index, false) : step(100, true);
    },
    return(value: number) {
      return step(value, false);
    },
    throw(error: unknown) {
      console.log("delegate throws", (error as Error).message);
      return step(-1, true);
    },
  };
}

function* delegated(limit: number): Generator<number, number, unknown> {
  return yield* counter(limit);
}

function report(label: string, value: unknown): void {
  console.log(label, value, "done reads:", trail.join(" "));
}

// The ordinary walk: one reading per step, the last of which completes it.
const walk = delegated(2);
report("walk.next", walk.next().value);
report("walk.next", walk.next().value);
report("walk.next", walk.next().value);

// return() answered with {done: false}: the outer generator yields that value
// and keeps delegating, and exactly one more reading happens here.
const closed = delegated(5);
report("closed.next", closed.next().value);
report("closed.return", closed.return(7).value);
report("closed.next", closed.next().value);
report("closed.return", closed.return(8).value);

// throw() answered with a done step: the delegation completes with its value.
const thrown = delegated(5);
report("thrown.next", thrown.next().value);
report("thrown.throw", thrown.throw(new Error("stop")).value);

// A getter that answers false once and true after that: Node reads it once,
// so the step is not done and its value is yielded. A second reading would
// close the loop instead and finish the generator at that step.
function once(value: number): any {
  let seen = 0;
  return {
    value,
    get done() {
      seen++;
      trail.push(`once:${value}:${seen}`);
      return seen > 1;
    },
  };
}

function singleStep(): any {
  return {
    [Symbol.iterator]() {
      return this;
    },
    next() {
      return once(41);
    },
    return(value: number) {
      return once(value);
    },
  };
}

function* singleStepDelegate(): Generator<number, number, unknown> {
  return yield* singleStep();
}

const flipping = singleStepDelegate();
report("flipping.next", flipping.next().value);
report("flipping.return", flipping.return(9).value);
report("flipping.next", flipping.next().value);
