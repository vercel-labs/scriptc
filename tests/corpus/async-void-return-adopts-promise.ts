// An async function whose result is void settles where the promise it
// returns does, and a rejection of that promise rejects the function's own,
// although the settled value is dropped. The forms: a statement and a concise
// body, a conditional body, and a value whose type is only known at run time.

const log: string[] = [];

const wait = (ms: number, name: string, fail = false): Promise<void> =>
  new Promise((resolve, reject) =>
    setTimeout(() => {
      log.push(name);
      if (fail) reject(new Error(name));
      else resolve();
    }, ms),
  );

const job: any = {
  run: (name: string) => wait(5, name),
  fail: (name: string) => wait(5, name, true),
  value: () => 7,
  nothing: () => undefined,
};

async function statement(): Promise<void> {
  return job.run("statement");
}

const expression = async (): Promise<void> => job.run("expression");

async function early(which: boolean): Promise<void> {
  if (which) return job.run("early");
  await wait(1, "late");
}

async function plain(): Promise<void> {
  return job.value();
}

async function nothing(): Promise<void> {
  return job.nothing();
}

class Runner {
  count = 0;
  async go(): Promise<void> {
    return job.run("method");
  }
  // An arm that is no promise keeps running for its effect alone.
  step = async (which: boolean): Promise<void> =>
    which ? job.run("step") : void (this.count += 1);
}

const conditional = async (which: boolean): Promise<void> =>
  which ? wait(3, "conditional a") : wait(4, "conditional b");

const untypedArm = async (which: boolean): Promise<void> =>
  which ? job.run("untyped arm") : job.value();

const oneArm = async (which: boolean): Promise<void> => (which ? wait(3, "one arm") : undefined);

const nested = async (n: number): Promise<void> =>
  n === 0 ? wait(3, "nested 0") : n === 1 ? job.run("nested 1") : void job.value();

async function conditionalStatement(which: boolean): Promise<void> {
  return which ? wait(3, "statement a") : job.run("statement b");
}

const runner = new Runner();
const all: [string, () => Promise<void>][] = [
  ["statement", statement],
  ["expression", expression],
  ["early", () => early(true)],
  ["late", () => early(false)],
  ["plain", plain],
  ["nothing", nothing],
  ["method", () => runner.go()],
  ["step", () => runner.step(true)],
  ["step without a promise", () => runner.step(false)],
  ["conditional a", () => conditional(true)],
  ["conditional b", () => conditional(false)],
  ["untyped arm", () => untypedArm(true)],
  ["untyped value", () => untypedArm(false)],
  ["one arm", () => oneArm(true)],
  ["other arm", () => oneArm(false)],
  ["nested 0", () => nested(0)],
  ["nested 1", () => nested(1)],
  ["nested 2", () => nested(2)],
  ["statement a", () => conditionalStatement(true)],
  ["statement b", () => conditionalStatement(false)],
];
for (const [name, start] of all) {
  await start();
  console.log(`${name}: ${log.splice(0).join()}`);
}
console.log(runner.count);

async function outcome(start: () => Promise<void>): Promise<string> {
  try {
    await start();
    return `fulfilled ${log.splice(0).join()}`;
  } catch (error) {
    return `rejected ${error instanceof Error ? error.message : ""}, ${log.splice(0).join()}`;
  }
}

console.log(await outcome(async () => job.fail("untyped")));
console.log(await outcome(async () => (runner.count > 0 ? wait(1, "typed", true) : wait(1, "no"))));

// The function's own handlers never see the rejection of a promise it returns
// without `await`, and `finally` runs before that promise settles.
console.log(
  await outcome(async () => {
    try {
      return job.fail("returned");
    } catch {
      log.push("caught inside");
    } finally {
      log.push("finally");
    }
  }),
);

// An async generator awaits what it returns, inside its own handlers.
async function* steps(fail: boolean): AsyncGenerator<number, void> {
  yield 1;
  try {
    return fail ? job.fail("generator fails") : job.run("generator");
  } catch {
    log.push("caught inside");
  }
}
for (const fail of [false, true]) {
  let sum = 0;
  for await (const n of steps(fail)) sum += n;
  console.log(sum, log.splice(0).join());
}

async function* optional(promise: Promise<void> | undefined): AsyncGenerator<number, void> {
  yield 1;
  try {
    return promise;
  } catch {
    log.push("caught inside");
  }
}
for (const promise of [wait(1, "optional"), undefined, wait(1, "optional fails", true)]) {
  for await (const n of optional(promise)) log.push(String(n));
  console.log(log.splice(0).join());
}

// A slot of the library type PromiseLike may hold a promise.
const hook = async (run: () => void | PromiseLike<void>): Promise<void> => run();
await hook(() => wait(1, "hook"));
await hook(() => {
  log.push("no promise");
});
console.log(log.splice(0).join());

// The settlement takes the turns of a returned promise, and a value takes none.
const order: string[] = [];
const settled: any = Promise.resolve(1);
const store: any = { items: new Map<string, number>() };
const turns = [
  (async (): Promise<void> => settled)().then(() => order.push("untyped promise")),
  (async (): Promise<void> => job.value())().then(() => order.push("untyped value")),
  (async (): Promise<void> => store.items.set("a", 1))().then(() => order.push("untyped object")),
  (async (): Promise<void> => (runner.count > 0 ? Promise.resolve() : undefined))().then(() =>
    order.push("typed promise"),
  ),
  Promise.resolve()
    .then(() => order.push("turn 1"))
    .then(() => order.push("turn 2"))
    .then(() => order.push("turn 3"))
    .then(() => order.push("turn 4")),
];
await Promise.all(turns);
console.log(order.join(", "));
