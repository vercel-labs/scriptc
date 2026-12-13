import events from "node:events";
import { EventEmitter } from "node:events";

console.log("default", EventEmitter.captureRejections);
EventEmitter.captureRejections = true;
console.log("raised", EventEmitter.captureRejections);
try {
  EventEmitter.captureRejections = 1 as unknown as boolean;
} catch (error) {
  const e = error as Error & { code: string };
  console.log("static set", e.code, e.message);
}
const snapshot = new EventEmitter();
EventEmitter.captureRejections = false;

const reads: string[] = [];
const options = {
  get captureRejections(): boolean {
    reads.push("read");
    return true;
  },
};
const fromOptions = new EventEmitter(options);
console.log("option reads", reads.length);
const inherited = new EventEmitter();
console.log("off", fromOptions.emit("missing"), inherited.emit("missing"));

const opted = new EventEmitter({ captureRejections: false });
snapshot.on("error", (error: Error) => {
  console.log("snapshot error", error.message);
});
snapshot.on("snap", async () => {
  throw new Error("snap");
});
opted.on("error", () => {
  console.log("opted error");
});
opted.on("opt", async () => {
  throw new Error("opt");
});
snapshot.emit("snap");
opted.emit("opt");

const symbol = EventEmitter.captureRejectionSymbol;
const handler = new EventEmitter({ captureRejections: true });
const anyHandler = handler as any;
anyHandler[symbol] = (reason: Error, type: string, n: number) => {
  console.log("handler", reason.message, type, n);
};
handler.on("error", () => {
  console.log("handler error event");
});
handler.on("work", async (n: number) => {
  throw new Error(`handled ${n}`);
});
handler.emit("work", 3);

class Bus extends EventEmitter {
  constructor(options: { captureRejections: boolean }) {
    super(options);
  }
}

const subclassed = new Bus({ captureRejections: true });
const anySubclassed = subclassed as any;
anySubclassed[symbol] = (reason: Error, type: string, n: number) => {
  console.log("bus handler", reason.message, type, n);
};
subclassed.on("error", () => {
  console.log("bus error event");
});
subclassed.on("bus work", async (n: number) => {
  throw new Error(`bus ${n}`);
});
subclassed.emit("bus work", 5);

type ThrowingThen = { then: () => string };

const throwing: ThrowingThen = {
  then: (): string => {
    throw new Error("then boom");
  },
};
const thenable = new EventEmitter({ captureRejections: true });
thenable.on("error", (err: Error) => {
  console.log("then error", err.message);
});
thenable.on("value", (): ThrowingThen => throwing);
console.log("then emit", thenable.emit("value"));

const both = new EventEmitter({ captureRejections: true });
const anyBoth = both as any;
anyBoth[symbol] = (reason: Error, type: string) => {
  console.log("both handler", reason.message, type);
};
both.on("error", (err: Error) => {
  console.log("both error", err.message);
});
both.on("both", (): ThrowingThen => throwing);
console.log("both emit", both.emit("both"));
both.on("after", async () => {
  throw new Error("still armed");
});
both.emit("after");

const pending = new EventEmitter({ captureRejections: true });
pending.on("wait", async () => {
  await new Promise<void>(() => {});
});
pending.emit("wait");
console.log("pending emitted");

const extra = new EventEmitter({ captureRejections: true });
const anyExtra = extra as any;
anyExtra[symbol] = (reason: Error, type: string, a: number, b: string) => {
  console.log("extra handler", reason.message, type, a, b);
};
extra.on("error", () => {
  console.log("extra error event");
});
extra.on("extra work", async () => {
  throw new Error("extra");
});
extra.emit("extra work", 5, "six");

const inferred = new EventEmitter({ captureRejections: true });
inferred.on("error", (err: Error) => {
  console.log("inferred error", err.message);
});
inferred.on("inferred", () => throwing);
console.log("inferred emit", inferred.emit("inferred"));

try {
  new EventEmitter({ captureRejections: 1 as any });
} catch (error) {
  const e = error as Error & { code: string };
  console.log("bad option", e.code, e.message);
}

const seen: string[] = [];
const bus = new EventEmitter(options);
bus.on("error", (error: Error) => {
  seen.push(`error:${error.message}`);
});
bus.on("task", async (n: number, label: string) => {
  seen.push(`ran:${n}:${label}`);
  throw new Error(`rejected ${n}`);
});
seen.push("before");
bus.emit("task", 1, "first");
seen.push("after");
console.log("sync", seen.join(","));

process.on("unhandledRejection", (reason) => {
  console.log("unhandled", (reason as Error).message);
});

setTimeout(() => {
  console.log("later", seen.join(","));
}, 20);

events.captureRejections = true;
const moduleDefault = new EventEmitter();
events.captureRejections = false;
moduleDefault.on("error", (err: Error) => {
  console.log("module error", err.message);
});
moduleDefault.on("module work", async () => {
  throw new Error("module default");
});
moduleDefault.emit("module work");

const throwingString = new EventEmitter({ captureRejections: true });
throwingString.on("error", (err: Error) => {
  console.log("throwing string error", err.message);
});
throwingString.on("str", (): string => {
  throw new Error("boom");
});
try {
  throwingString.emit("str");
  console.log("str emit returned");
} catch (error) {
  console.log("str caught", (error as Error).message);
}
