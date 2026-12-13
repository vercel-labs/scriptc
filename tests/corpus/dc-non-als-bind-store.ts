import * as dc from "node:diagnostics_channel";
import { AsyncLocalStorage } from "node:async_hooks";

const log: string[] = [];
const channel = dc.channel("corpus:non-als-store");
const store: any = {
  run(context: unknown, next: any): unknown {
    log.push(`run:${String(context)}:this=${this === store}:next-args=${String(next.length)}`);
    return next();
  },
};

console.log("inactive:", channel.hasSubscribers);
channel.bindStore(store, (data: unknown) => `T:${String(data)}`);
console.log("bound:", channel.hasSubscribers);
channel.subscribe((message: unknown) => log.push(`sub:${String(message)}`));

const returned = channel.runStores(
  { id: 1 },
  function (this: any, first: number, second: number): string {
    log.push(`body:this=${String(this.tag)}:${first}:${second}`);
    return "body-result";
  },
  { tag: "T" },
  7,
  8,
);
console.log("returned:", returned);
console.log("log:", log.join(" | "));

const plainLog: string[] = [];
const plain: any = {
  run(context: unknown, next: any): unknown {
    plainLog.push(`plain:${String(context)}`);
    return next();
  },
};
const plainChannel = dc.channel("corpus:non-als-plain");
plainChannel.bindStore(plain);
console.log("plain:", plainChannel.runStores(42, () => "plain-body"), plainLog.join(" | "));

plainLog.length = 0;
const rebindChannel = dc.channel("corpus:non-als-rebind");
rebindChannel.bindStore(plain, (data: unknown) => `one:${String(data)}`);
rebindChannel.bindStore(plain, (data: unknown) => `two:${String(data)}`);
rebindChannel.runStores("x", () => "rebound");
console.log("rebind:", plainLog.join(" | "));
console.log(
  "unbind:",
  rebindChannel.unbindStore(plain),
  rebindChannel.unbindStore(plain),
  rebindChannel.hasSubscribers,
);

const als = new AsyncLocalStorage<string>();
const mixedLog: string[] = [];
const custom: any = {
  run(context: unknown, next: any): unknown {
    mixedLog.push(`custom:${String(context)}:als=${String(als.getStore())}`);
    const result = next();
    mixedLog.push(`custom-after:als=${String(als.getStore())}`);
    return result;
  },
};
const mixedChannel = dc.channel("corpus:non-als-mixed");
mixedChannel.bindStore(als, (data: unknown) => `A:${String(data)}`);
mixedChannel.bindStore(custom, (data: unknown) => `C:${String(data)}`);
mixedChannel.subscribe(() => mixedLog.push(`sub:als=${String(als.getStore())}`));
console.log(
  "mixed:",
  mixedChannel.runStores("d", () => {
    mixedLog.push(`body:als=${String(als.getStore())}`);
    return "mixed-result";
  }),
);
console.log(mixedLog.join(" | "));
console.log("mixed restored:", als.getStore());

const nullChannel = dc.channel("corpus:non-als-null");
nullChannel.bindStore(null as any);
console.log("null bound:", nullChannel.hasSubscribers);
try {
  nullChannel.runStores("x", () => "never");
} catch (error) {
  console.log("null store:", (error as Error).constructor.name, "|", (error as Error).message);
}

const noRun: any = {};
const noRunChannel = dc.channel("corpus:non-als-norun");
noRunChannel.bindStore(noRun);
try {
  noRunChannel.runStores("x", () => "never");
} catch (error) {
  console.log("no run:", (error as Error).constructor.name, "|", (error as Error).message);
}

const skipChannel = dc.channel("corpus:non-als-skip");
const skip: any = {
  run(): unknown {
    return "store-return";
  },
};
skipChannel.bindStore(skip);
skipChannel.subscribe(() => console.log("skip publish (must not run)"));
console.log("skip:", skipChannel.runStores("x", () => "body (must not run)"));

let twicePublishes = 0;
const twiceChannel = dc.channel("corpus:non-als-twice");
const twice: any = {
  run(context: unknown, next: any): unknown {
    const first = next() as number;
    const second = next() as number;
    return first + second;
  },
};
twiceChannel.bindStore(twice);
twiceChannel.subscribe(() => twicePublishes++);
console.log("twice:", twiceChannel.runStores("x", () => 1), twicePublishes);

const boomChannel = dc.channel("corpus:non-als-throw");
const boom: any = {
  run(): unknown {
    throw new Error("store boom");
  },
};
boomChannel.bindStore(boom);
try {
  boomChannel.runStores("x", () => "never");
} catch (error) {
  console.log("store throw:", (error as Error).message);
}
console.log("bound after throw:", boomChannel.hasSubscribers);

const tracing = dc.tracingChannel("corpus:non-als-tracing");
const traceLog: string[] = [];
const traceStore: any = {
  run(context: unknown, next: any): unknown {
    traceLog.push(`tc-run:${JSON.stringify(context)}`);
    return next();
  },
};
tracing.start.bindStore(traceStore, (context: unknown) => ({ wrapped: (context as any).step }));
tracing.start.subscribe((message: unknown) => traceLog.push(`start:${JSON.stringify(message)}`));
tracing.end.subscribe((message: unknown) => traceLog.push(`end:${JSON.stringify(message)}`));
console.log("trace:", tracing.traceSync((value: number) => value * 2, { step: "one" }, undefined, 21));
console.log(traceLog.join(" | "));

const asyncLog: string[] = [];
const asyncStore: any = {
  run(context: unknown, next: any): unknown {
    asyncLog.push(`async-run:${JSON.stringify(context)}`);
    return next();
  },
};
tracing.asyncStart.bindStore(asyncStore);
tracing.asyncStart.subscribe(() => asyncLog.push("asyncStart"));
tracing.asyncEnd.subscribe(() => asyncLog.push("asyncEnd"));
tracing.traceCallback(
  (callback: (error: unknown, value: number) => void) => {
    asyncLog.push("traced-call");
    callback(null, 5);
  },
  -1,
  { step: "callback" },
  undefined,
  (error: unknown, value: number) => {
    asyncLog.push(`callback:${String(value)}`);
  },
);
console.log(asyncLog.join(" | "));

const overriding = dc.tracingChannel("corpus:non-als-trace-promise");
const override: any = {
  run(): number {
    return 42;
  },
};
overriding.start.bindStore(override);
console.log("override:", typeof overriding.tracePromise(() => Promise.resolve(2), {}));

const held = overriding.tracePromise(() => Promise.resolve(2), {});
console.log("held:", typeof held);

const arrayStore: any = [];
arrayStore.run = function (context: unknown, next: any): unknown {
  console.log("array run:", String(context), this === arrayStore);
  return next();
};
const arrayChannel = dc.channel("corpus:non-als-array");
arrayChannel.bindStore(arrayStore);
console.log("array:", arrayChannel.runStores("a", () => "array-body"), arrayChannel.unbindStore(arrayStore));

const getterChannel = dc.channel("corpus:non-als-getter");
const throwing: any = {
  get run(): any {
    throw new Error("run getter boom");
  },
};
getterChannel.bindStore(throwing);
try {
  getterChannel.runStores("g", () => "never");
} catch (error) {
  console.log("getter throw:", (error as Error).message);
}

const readingChannel = dc.channel("corpus:non-als-reading");
let reads = 0;
const readThrough: any = {
  get run(): any {
    reads++;
    return function (context: unknown, next: any): unknown {
      return next();
    };
  },
};
readingChannel.bindStore(readThrough);
console.log("read through:", readingChannel.runStores("r", () => "read-body"), reads);

const saverChannel = dc.channel("corpus:non-als-saved-next");
let kept: any = null;
const saver: any = {
  run(context: unknown, next: any): unknown {
    kept = next;
    return next();
  },
};
saverChannel.bindStore(saver, (value: unknown) => `S:${String(value)}`);
console.log("saved:", saverChannel.runStores("s", () => "saved-body"));
console.log("saved unbind:", saverChannel.unbindStore(saver), typeof kept);
kept = null;
console.log("saved dropped:", kept);

const cycleChannel = dc.channel("corpus:non-als-cycle");
function saveNextOnStore(): void {
  let store: any = {
    saved: null,
    run(this: any, data: unknown, next: any): unknown {
      this.saved = next;
      console.log("cycle saved:", data, typeof this.saved);
      return next();
    },
  };
  cycleChannel.bindStore(store, (value: unknown) => `ctx:${String(value)}`);
  console.log("cycle result:", cycleChannel.runStores("one", () => 42));
  console.log("cycle unbind:", cycleChannel.unbindStore(store), cycleChannel.hasSubscribers);
  store = null;
}
saveNextOnStore();
console.log("cycle done:", cycleChannel.hasSubscribers);
