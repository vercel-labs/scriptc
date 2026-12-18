// Typed AbortSignal and AbortController members compile to native static
// calls: aborted, reason, onabort, throwIfAborted, the inherited
// EventTarget methods (listener objects and options included),
// controller.signal and controller.abort(reason). The runtime behavior is
// Node's: listener order and duplicate removal, `once`, the trusted abort
// Event, custom and default reasons, AbortSignal.abort/timeout/any.
import { setTimeout as sleep } from "node:timers/promises";

function show(reason: unknown): string {
  if (reason instanceof Error) return `${reason.name}: ${reason.message}`;
  return `${typeof reason} ${String(reason)}`;
}

function attempt(label: string, fn: () => void): void {
  try {
    fn();
    console.log(label, "no throw");
  } catch (caught) {
    console.log(label, show(caught));
  }
}

async function main(): Promise<void> {
  const controller = new AbortController();
  const signal = controller.signal;
  console.log("initial", signal.aborted, signal.reason === undefined, controller.signal === signal);

  const log: string[] = [];
  const removed = (): void => {
    log.push("removed");
  };
  const listener = (event: Event): void => {
    log.push(`abort:${event.type}:${event.target === signal}:${event.isTrusted}`);
  };
  signal.addEventListener("abort", listener);
  signal.addEventListener("abort", listener);
  signal.addEventListener("abort", removed);
  signal.addEventListener("abort", () => log.push("once"), { once: true });
  signal.removeEventListener("abort", removed);
  const observer = {
    handleEvent(event: Event): void {
      log.push(`object:${event.type}`);
    },
  };
  signal.addEventListener("abort", observer);
  let onabortThis = false;
  signal.onabort = function (this: AbortSignal, event: Event): void {
    onabortThis = this === signal;
    log.push(`onabort:${event.type}`);
  };
  controller.abort("why");
  console.log("aborted", signal.aborted, show(signal.reason), onabortThis, log.join(","));

  controller.abort("ignored");
  console.log("second abort", show(signal.reason));

  attempt("throwIfAborted", () => signal.throwIfAborted());
  attempt("throwIfAborted clear", () => new AbortController().signal.throwIfAborted());

  const defaultReason = new AbortController();
  defaultReason.abort();
  console.log("default reason", show(defaultReason.signal.reason));

  const failure = new TypeError("custom");
  const withError = new AbortController();
  withError.abort(failure);
  console.log("error reason", withError.signal.reason === failure);

  // A listener object keeps its identity: the same object registers once.
  const objectLog: string[] = [];
  const object = {
    handleEvent(event: Event): void {
      objectLog.push(event.type);
    },
  };
  const objectSignal = new AbortController().signal;
  objectSignal.addEventListener("go", object);
  objectSignal.addEventListener("go", object);
  objectSignal.dispatchEvent(new Event("go"));
  console.log("object identity", objectLog.join(","));

  // options.signal removes the listener when that signal aborts.
  const optionsSignal = new AbortController();
  const optionLog: string[] = [];
  const removal = new AbortController();
  optionsSignal.signal.addEventListener("work", () => optionLog.push("work"), {
    signal: removal.signal,
  });
  optionsSignal.signal.dispatchEvent(new Event("work"));
  removal.abort();
  optionsSignal.signal.dispatchEvent(new Event("work"));
  console.log("options.signal", optionLog.join(","));

  // onabort reads back the handler and clears to null.
  const handlerSignal = new AbortController().signal;
  const handler = (): void => {};
  handlerSignal.onabort = handler;
  console.log("onabort set", handlerSignal.onabort === handler);
  handlerSignal.onabort = null;
  console.log("onabort cleared", handlerSignal.onabort);

  // dispatchEvent answers false for a cancelled event.
  const dispatchSignal = new AbortController().signal;
  dispatchSignal.addEventListener("ping", (event: Event) => event.preventDefault());
  const cancelled = new Event("ping", { cancelable: true });
  console.log("dispatch", dispatchSignal.dispatchEvent(cancelled), cancelled.defaultPrevented);
  console.log("dispatch unknown", dispatchSignal.dispatchEvent(new Event("unknown")));

  const immediate = AbortSignal.abort("now");
  console.log("static abort", immediate.aborted, show(immediate.reason));

  const timed = AbortSignal.timeout(5);
  console.log("timeout before", timed.aborted);
  await sleep(20);
  console.log("timeout after", timed.aborted, show(timed.reason));

  const first = new AbortController();
  const second = new AbortController();
  const composite = AbortSignal.any([first.signal, second.signal]);
  let compositeCalls = 0;
  composite.addEventListener("abort", () => compositeCalls++);
  second.abort("second");
  first.abort("first");
  console.log(
    "any",
    composite.aborted,
    compositeCalls,
    show(composite.reason),
    composite.reason === second.signal.reason,
  );

  const single = new AbortController();
  console.log("any single", AbortSignal.any([single.signal]) === single.signal);
  console.log("any empty", AbortSignal.any([]).aborted);
}

void main();
