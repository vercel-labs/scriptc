var asyncLog: string[] = [];
const mark = (s: string): void => {
  asyncLog.push(s);
  console.log(s);
};
const attempt = async (label: string, f: () => unknown): Promise<void> => {
  try {
    const v = await f();
    mark(label + " ok " + (v === undefined ? "undefined" : String(v)));
  } catch (e) {
    if (e instanceof Error) mark(label + " " + e.name + ": " + e.message);
    else mark(label + " thrown " + String(e));
  }
};

class AsyncResource {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  async [Symbol.asyncDispose](): Promise<void> {
    await null;
    mark("adispose " + this.name);
  }
}
class SyncResource {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  [Symbol.dispose](): void {
    mark("sdispose " + this.name);
  }
}
class ThrowingSyncResource {
  readonly log: string[];
  constructor(log: string[]) {
    this.log = log;
  }
  [Symbol.dispose](): void {
    this.log.push("S");
    throw new Error("typed sync");
  }
}
class ThenableResource {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  [Symbol.asyncDispose](): PromiseLike<void> {
    mark("thenable resource " + this.name);
    return {
      then(resolve: () => void) {
        queueMicrotask(resolve);
      },
    } as unknown as PromiseLike<void>;
  }
}

const stack = new AsyncDisposableStack();
console.log(
  "about:",
  stack.disposed,
  typeof stack,
  String(stack[Symbol.toStringTag]),
  Object.prototype.toString.call(stack),
  String(stack),
  stack instanceof AsyncDisposableStack,
  stack instanceof DisposableStack,
  JSON.stringify(stack),
  Object.prototype.hasOwnProperty.call(stack, "use"),
);
console.log(
  "members:",
  stack.use.length,
  stack.adopt.length,
  stack.defer.length,
  stack.move.length,
  stack.disposeAsync.length,
  stack.use.name,
  stack.move.name,
  stack.disposeAsync.name,
  stack[Symbol.asyncDispose] === stack.disposeAsync,
  Symbol.dispose in stack,
);
const kept = stack.use(new AsyncResource("kept"));
mark("use returns " + kept.name);
stack.defer(() => mark("deferred"));
mark("before dispose " + stack.disposed);
await stack.disposeAsync();
mark("after dispose " + stack.disposed);
await attempt("disposeAsync on a disposed stack", () => stack.disposeAsync());

const ordered = new AsyncDisposableStack();
ordered.adopt("value", (v) => mark("adopt " + String(v)));
ordered.defer(() => mark("defer"));
ordered.use(new SyncResource("sync"));
ordered.use(new AsyncResource("async"));
const pending = ordered.disposeAsync();
mark("disposed at the call " + ordered.disposed);
await pending;
mark("disposal awaited");

const ticks: string[] = [];
const timed = new AsyncDisposableStack();
timed.defer(() => {
  ticks.push("d1");
});
timed.defer(() => {
  ticks.push("d2");
});
queueMicrotask(() => {
  ticks.push("micro1");
});
const timedPromise = timed.disposeAsync();
queueMicrotask(() => {
  ticks.push("micro2");
});
void timedPromise.then(() => {
  ticks.push("then");
});
queueMicrotask(() => {
  ticks.push("micro3");
});
await timedPromise;
mark("ticks " + ticks.join(","));

const thenableTicks: string[] = [];
const thenable = new AsyncDisposableStack();
thenable.defer((): PromiseLike<void> => {
  thenableTicks.push("thenable disposer");
  return {
    then(resolve: () => void) {
      thenableTicks.push("then called");
      queueMicrotask(() => {
        thenableTicks.push("then resolve");
        resolve();
      });
    },
  } as unknown as PromiseLike<void>;
});
await thenable.disposeAsync();
thenableTicks.push("awaited");
mark("thenable " + thenableTicks.join(","));

const thenableStack = new AsyncDisposableStack();
thenableStack.use(new ThenableResource("t"));
await thenableStack.disposeAsync();
mark("thenable resource awaited");

const pendingOrder: string[] = [];
const pendingDisposer = new AsyncDisposableStack();
pendingDisposer.defer(
  () =>
    new Promise<void>((resolve) => {
      setTimeout(() => {
        pendingOrder.push("timer");
        resolve();
      }, 1);
    }),
);
pendingDisposer.defer(() => {
  pendingOrder.push("second entry");
});
await pendingDisposer.disposeAsync();
pendingOrder.push("awaited");
mark("pending " + pendingOrder.join(","));

function abandon(): void {
  const stack = new AsyncDisposableStack();
  let pending: Promise<void> | undefined;
  stack.defer(() => {
    void pending;
  });
  stack.defer(() => {
    pending = new Promise<void>(() => {});
    return pending;
  });
  void stack.disposeAsync();
}
abandon();
mark("abandoned");

function throwPending(): void {
  const stack = new AsyncDisposableStack();
  const pending = new Promise<void>(() => {});
  stack.defer(() => pending);
  stack.defer(() => {
    throw pending;
  });
  void stack.disposeAsync();
}
throwPending();
mark("throw pending");

function waitOnOwnResult(): void {
  const stack = new AsyncDisposableStack();
  let own: Promise<void> | undefined;
  stack.defer(() => own);
  stack.defer(
    () =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      }),
  );
  own = stack.disposeAsync();
}
waitOnOwnResult();
mark("own result");

async function ordering(
  label: string,
  register: (s: AsyncDisposableStack, log: string[]) => void,
): Promise<void> {
  const log: string[] = [];
  const s = new AsyncDisposableStack();
  register(s, log);
  queueMicrotask(() => {
    log.push("tick1");
  });
  const p = s.disposeAsync();
  queueMicrotask(() => {
    log.push("tick2");
  });
  queueMicrotask(() => {
    log.push("tick3");
  });
  const q = p.catch((e: unknown) => {
    log.push("failure:" + (e instanceof Error ? e.message : String(e)));
  });
  await q;
  log.push("settled");
  mark(label + " " + log.join(" | "));
}

await ordering("sync-fallback-throw", (s, log) => {
  s.defer(() => {
    log.push("A");
  });
  s.use({
    [Symbol.dispose](): void {
      log.push("S");
      throw new Error("sync");
    },
  });
  s.defer(() => {
    log.push("Z");
  });
});
await ordering("async-method-throw", (s, log) => {
  s.defer(() => {
    log.push("A");
  });
  s.use({
    [Symbol.asyncDispose](): Promise<void> {
      log.push("S");
      throw new Error("asyncsync");
    },
  });
  s.defer(() => {
    log.push("Z");
  });
});
await ordering("typed-fallback-throw", (s, log) => {
  s.defer(() => {
    log.push("A");
  });
  s.use(new ThrowingSyncResource(log));
  s.defer(() => {
    log.push("Z");
  });
});

let getterReads = 0;
const getterResource = {
  get [Symbol.asyncDispose]() {
    getterReads++;
    mark("getter " + getterReads);
    return async (): Promise<void> => {
      await null;
      mark("getter resource disposed");
    };
  },
};
const read = new AsyncDisposableStack();
read.use(getterResource);
mark("after use reads " + getterReads);
await read.disposeAsync();
mark("after dispose reads " + getterReads);

await attempt("use number", () => new AsyncDisposableStack().use(5 as unknown as AsyncDisposable));
await attempt("use empty object", () => new AsyncDisposableStack().use({} as unknown as AsyncDisposable));
await attempt("use null", () => new AsyncDisposableStack().use(null));
await attempt("defer non-function", () => new AsyncDisposableStack().defer(3 as unknown as () => void));
await attempt("use non-callable asyncDispose", () => {
  const bad = { [Symbol.asyncDispose]: 5 } as unknown as AsyncDisposable;
  return new AsyncDisposableStack().use(bad);
});

const moved = new AsyncDisposableStack();
moved.defer(() => mark("moved defer"));
const target = moved.move();
mark("move " + moved.disposed + " " + target.disposed + " " + (target instanceof AsyncDisposableStack));
await attempt("use on a disposed stack", () => moved.use(null));
await attempt("move on a disposed stack", () => moved.move());
await target.disposeAsync();

const chained = new AsyncDisposableStack();
chained.defer(() => {
  throw new Error("first");
});
chained.defer(async () => {
  throw new TypeError("second");
});
chained.defer(() => {
  throw new RangeError("third");
});
try {
  await chained.disposeAsync();
  mark("no throw");
} catch (e) {
  if (e instanceof SuppressedError) {
    const chain: string[] = [];
    let cur: unknown = e;
    while (cur instanceof SuppressedError) {
      chain.push((cur.error as Error).name + ":" + (cur.error as Error).message);
      cur = cur.suppressed;
    }
    chain.push(cur instanceof Error ? cur.name + ":" + cur.message : String(cur));
    mark("chain " + e.name + " " + e.message + " " + chain.join(" <- "));
  } else {
    mark("not suppressed " + String(e));
  }
}

const plainValues = new AsyncDisposableStack();
plainValues.defer(() => Promise.reject(7));
plainValues.defer(() => {
  throw "string";
});
try {
  await plainValues.disposeAsync();
} catch (e) {
  if (e instanceof SuppressedError) {
    mark(
      "non-error chain " + String(e.error) + " " + typeof e.suppressed + " " + String(e.suppressed),
    );
  }
}

const reentrant = new AsyncDisposableStack();
reentrant.defer(async () => {
  mark("inside disposed " + reentrant.disposed);
  await attempt("defer during disposal", () => reentrant.defer(() => {}));
  await attempt("move during disposal", () => reentrant.move());
});
await reentrant.disposeAsync();

const nested = new AsyncDisposableStack();
const child = nested.use(new AsyncDisposableStack());
child.defer(() => mark("child defer"));
await nested.disposeAsync();
mark("child disposed " + child.disposed);

for (let i = 0; i < 3; i++) {
  const unreached = new AsyncDisposableStack();
  unreached.defer(() => mark("never " + unreached.disposed));
}
mark("unreached stacks done");

function makeStack(): AsyncDisposableStack {
  const made = new AsyncDisposableStack();
  made.defer(() => mark("made stack disposed"));
  return made;
}
{
  await using made = makeStack();
  mark("in made " + made.disposed);
}

async function scoped(): Promise<void> {
  await using local = new AsyncDisposableStack();
  local.defer(() => mark("scoped defer"));
  local.use(new AsyncResource("scoped"));
  mark("in scope " + local.disposed);
}
await scoped();
mark("after scope");

async function failingScope(): Promise<void> {
  await using local = new AsyncDisposableStack();
  local.defer(() => mark("failing disposed"));
  local.defer(() => {
    throw new Error("disposal fails");
  });
  throw new Error("body fails");
}
try {
  await failingScope();
} catch (e) {
  if (e instanceof SuppressedError) {
    mark("scope " + (e.error as Error).message + " / " + (e.suppressed as Error).message);
  } else if (e instanceof Error) {
    mark("scope plain " + e.message);
  }
}

async function syncUsingOverStack(): Promise<void> {
  try {
    const real = new AsyncDisposableStack();
    real.defer(() => mark("never"));
    using local = real as unknown as Disposable;
    mark("unreachable");
  } catch (e) {
    if (e instanceof Error) mark("using over stack " + e.name + ": " + e.message);
  }
}
await syncUsingOverStack();

using topSync = new SyncResource("top");
await using topAsync = makeStack();
mark("module body");

switch (asyncLog.length > 0 ? 1 : 0) {
  case 1: {
    using inCase = new SyncResource("case");
    await using asyncInCase = new AsyncResource("case-async");
    mark("in case");
    break;
  }
  default:
    mark("default");
}
mark("after switch");
