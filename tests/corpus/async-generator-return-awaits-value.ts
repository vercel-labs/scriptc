// AsyncGenerator's return() awaits its argument: AsyncGeneratorYield takes an
// Await step on the return completion before the body resumes, so `.return(p)`
// answers with what p fulfils with (never p itself) and a rejected p rejects
// the request, completing the generator without running a body that never
// resumed. The same turns apply to a suspended, an unstarted and a completed
// generator, and to thenables as well as native promises.
const log: string[] = [];

function later(value: number): Promise<number> {
  return new Promise<number>((resolve) => queueMicrotask(() => resolve(value)));
}

function laterReject(message: string): Promise<number> {
  return new Promise<number>((_, reject) => queueMicrotask(() => reject(new Error(message))));
}

async function* counter(): AsyncGenerator<number, any> {
  yield 1;
  yield 2;
  return 3;
}

async function* counterFinally(): AsyncGenerator<number, any> {
  yield 1;
  try {
    yield 2;
  } finally {
    log.push("finally");
    yield 9;
    log.push("resumed");
  }
}

function show(label: string, result: any): void {
  console.log(label + " " + JSON.stringify({ value: result.value, done: result.done }));
}

async function rejected(label: string, request: Promise<any>): Promise<void> {
  try {
    const result = await request;
    show(label, result);
  } catch (e) {
    console.log(label + " rejected " + (e as Error).message);
  }
}

async function main(): Promise<void> {
  // Suspended at a yield: an already-settled promise, a pending one, and a
  // thenable each settle the request with their fulfilment.
  const settled = counter();
  await settled.next();
  show("suspended settled", await settled.return(Promise.resolve(55)));

  const pending = counter();
  await pending.next();
  show("suspended pending", await pending.return(later(56)));

  const thenable = counter();
  await thenable.next();
  const adopted = {
    then(resolve: (value: number) => void): void {
      resolve(57);
    },
  };
  show("suspended thenable", await thenable.return(adopted as any));

  // A rejection rejects the request, and the generator completes: no finally
  // runs and the next request answers a finished generator's done result.
  const rejects = counterFinally();
  await rejects.next();
  log.length = 0;
  await rejected("suspended rejected", rejects.return(laterReject("boom")));
  show("after rejection", await rejects.next());
  console.log("rejection log [" + log.join(" ") + "]");

  // An unstarted generator never runs its body, and still awaits the value.
  const unstarted = counter();
  show("unstarted promise", await unstarted.return(Promise.resolve(65)));

  // A completed generator keeps answering done results with the awaited value.
  const completed = counter();
  await completed.next();
  await completed.next();
  await completed.next();
  show("completed promise", await completed.return(later(75)));

  // The awaited value arrives before a yielding finally runs, and the finally's
  // own yield still owns the request.
  const yielding = counterFinally();
  await yielding.next();
  log.length = 0;
  const closed = yielding.return(later(66));
  log.push("requested");
  console.log("yielding first " + JSON.stringify(await closed));
  console.log("yielding next " + JSON.stringify(await yielding.next()));
  console.log("yielding log [" + log.join(" ") + "]");

  // A request queued behind an awaiting return() keeps its order: the promise's
  // settlement does not let it overtake the return.
  const queued = counter();
  await queued.next();
  const request = queued.return(later(44));
  const behind = queued.next();
  show("queued return", await request);
  show("queued next", await behind);

  // Awaiting a settled promise takes exactly the turn a plain value takes: the
  // same tick log either way.
  function ticker(label: string, steps: number): void {
    let i = 0;
    const step = (): void => {
      log.push(label + i);
      i++;
      if (i < steps) Promise.resolve().then(step);
    };
    Promise.resolve().then(step);
  }
  log.length = 0;
  const plain = counter();
  await plain.next();
  ticker("t", 5);
  show("plain turn", await plain.return(7));
  console.log("plain log [" + log.join(" ") + "]");

  log.length = 0;
  const awaited = counter();
  await awaited.next();
  ticker("t", 5);
  show("promise turn", await awaited.return(Promise.resolve(7)));
  console.log("promise log [" + log.join(" ") + "]");
}

main();
