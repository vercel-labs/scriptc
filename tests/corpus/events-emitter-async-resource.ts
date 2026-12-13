/* EventEmitterAsyncResource (node:events): an EventEmitter whose listeners run
 * inside the async scope of the AsyncResource its constructor built — the
 * string shorthand and the options form Node accepts, the resource's ids and
 * handle, the emit that installs the constructing store, and the manual
 * destroy with the constructor's own errors. */
import { EventEmitterAsyncResource, errorMonitor } from "node:events";
import {
  AsyncLocalStorage,
  createHook,
  executionAsyncId,
  executionAsyncResource,
  triggerAsyncId,
} from "node:async_hooks";

const types: string[] = [];
const bracket: string[] = [];
const hook = createHook({
  init: (_id: number, type: string) => types.push(type),
  before: () => bracket.push("before"),
  after: () => bracket.push("after"),
});
hook.enable();

const named = new EventEmitterAsyncResource("Probe");
console.log("shorthand:", types.join(","), named.constructor.name);
types.length = 0;
new EventEmitterAsyncResource({ name: "Opted" });
console.log("options:", types.join(","));
types.length = 0;
new EventEmitterAsyncResource({ name: "" });
console.log("empty name:", types.join(","));

console.log(
  "ids:",
  named.asyncId === named.asyncResource.asyncId(),
  named.triggerAsyncId === named.asyncResource.triggerAsyncId(),
  Number.isInteger(named.asyncId),
);
console.log("trigger option:", new EventEmitterAsyncResource({ name: "T", triggerAsyncId: 7 })
  .triggerAsyncId);

const als = new AsyncLocalStorage<string>();
const scoped = als.run("captured", () => new EventEmitterAsyncResource("Scoped"));
scoped.on("x", (value: number) => {
  console.log(
    "listener:",
    value,
    als.getStore(),
    executionAsyncId() === scoped.asyncId,
    executionAsyncResource() === scoped.asyncResource,
    triggerAsyncId() === scoped.triggerAsyncId,
  );
});
als.run("other", () => {
  console.log("emit:", scoped.emit("x", 1), als.getStore());
});
console.log("outside:", als.getStore());

const nested = new EventEmitterAsyncResource("Nested");
nested.on("a", () => {
  nested.emit("b");
});
nested.on("b", () => {});
nested.emit("a");
console.log("nested:", bracket.join(" "));
bracket.length = 0;

nested.on("error", () => {});
nested.on(errorMonitor, () => {});
nested.emit("error", new Error("boom"));
console.log("monitor:", bracket.join(" "));
bracket.length = 0;
hook.disable();

const destroyed: unknown = named.emitDestroy() as unknown;
named.emitDestroy();
console.log("destroy:", destroyed === undefined, named.emit("none"));

const cases: [string, () => unknown][] = [
  ["none", () => new EventEmitterAsyncResource(undefined)],
  ["number", () => new EventEmitterAsyncResource(42 as unknown as string)],
  ["name number", () => new EventEmitterAsyncResource({ name: 1 } as unknown as string)],
  ["fractional trigger", () => new EventEmitterAsyncResource({ name: "T", triggerAsyncId: 1.5 })],
  ["negative trigger", () => new EventEmitterAsyncResource({ name: "T", triggerAsyncId: -2 })],
];
for (const [label, make] of cases) {
  try {
    make();
    console.log("no throw:", label);
  } catch (error) {
    console.log(
      "error:",
      label,
      (error as Error).name,
      (error as { code?: string }).code,
      (error as Error).message,
    );
  }
}

const scopedMarks: string[] = [];
const summary = (label: string): void => {
  console.log(label + ":", scopedMarks.join(" "));
  scopedMarks.length = 0;
};

const only = new EventEmitterAsyncResource("OnlyError");
const sweep = createHook({
  before: () => scopedMarks.push("before"),
  after: () => scopedMarks.push("after"),
});
sweep.enable();
only.on("error", () => scopedMarks.push("error"));
only.emit("error", "boom");
summary("error without monitor");
only.on(errorMonitor, () => scopedMarks.push("monitor"));
only.emit("error", "again");
summary("error with monitor");
sweep.disable();

const single = new EventEmitterAsyncResource("Single");
const thrown = createHook({ before: () => scopedMarks.push("before"), after: () => scopedMarks.push("after") });
thrown.enable();
single.on("a", () => {
  scopedMarks.push("listener");
  throw new Error("listener-boom");
});
try {
  single.emit("a");
} catch (error) {
  scopedMarks.push("caught");
  console.log("throwing listener:", scopedMarks.join(" "), (error as Error).message);
}
thrown.disable();
scopedMarks.length = 0;

const back = new EventEmitterAsyncResource("Back");
const handler = back.asyncResource;
console.log(
  "eventEmitter:",
  handler.eventEmitter === back,
  handler.eventEmitter === back,
  new EventEmitterAsyncResource("Another").asyncResource.eventEmitter === back,
);

console.log("carried:", handler.eventEmitter.constructor.name, handler.eventEmitter.asyncId === back.asyncId);

for (const [label, options] of [
  ["string", { name: "x", captureRejections: "bad" }],
  ["number", { name: "x", captureRejections: 1 }],
  ["object", { name: "x", captureRejections: {} }],
  ["zero", { name: "x", captureRejections: 0 }],
  ["empty", { name: "x", captureRejections: "" }],
  ["false", { name: "x", captureRejections: false }],
] as [string, { name: string; captureRejections: unknown }][]) {
  try {
    new EventEmitterAsyncResource(options as unknown as string);
    console.log("no throw:", label);
  } catch (error) {
    console.log("error:", label, (error as { code?: string }).code, (error as Error).message);
  }
}

const reads: string[] = [];
const probed = {
  get name() {
    reads.push("name");
    return "Probed";
  },
  get captureRejections() {
    reads.push("capture");
    return 0;
  },
  get triggerAsyncId() {
    reads.push("trigger");
    return 1;
  },
};
new EventEmitterAsyncResource(probed as unknown as string);
console.log("option reads:", reads.join(" "));

for (const [label, values] of [
  ["absent", [undefined, 7]],
  ["stored", [2, 9]],
  ["string", [2, "x"]],
  ["negative", [2, -2]],
  ["fractional", [1.5, 3]],
  ["second absent", [2, undefined]],
] as [string, [number | string | undefined, number | string | undefined]][]) {
  const trail: string[] = [];
  let seen = 0;
  const stateful = {
    name: "Stateful",
    get triggerAsyncId() {
      trail.push("trigger");
      return values[Math.min(seen++, values.length - 1)];
    },
    get requireManualDestroy() {
      trail.push("manual");
      return false;
    },
  };
  try {
    const made = new EventEmitterAsyncResource(stateful as unknown as string);
    console.log(
      "stateful:",
      label,
      trail.join(","),
      made.triggerAsyncId === executionAsyncId() ? "exec" : made.triggerAsyncId,
    );
  } catch (error) {
    console.log("stateful error:", label, trail.join(","), (error as { code?: string }).code, (error as Error).message);
  }
}

const pending = new EventEmitterAsyncResource("Pending");
const order: string[] = [];
const destroyHook = createHook({
  destroy: (id: number) => {
    if (id === pending.asyncId) order.push("destroy");
  },
});
destroyHook.enable();
order.push("sync");
pending.emitDestroy();
pending.emitDestroy();
queueMicrotask(() => order.push("microtask"));
process.nextTick(() => order.push("nextTick"));
setImmediate(() => order.push("immediate"));
await new Promise((resolve) => setTimeout(resolve, 5));
destroyHook.disable();
console.log("repeated emitDestroy:", order.join(" "));
