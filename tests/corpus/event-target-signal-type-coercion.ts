// addEventListener converts the event type once, when it registers the
// listener with options.signal, and the abort hook removes that exact name
// later without converting again. A registration that fails before the
// conversion leaves the hook Node registers first, so aborting the signal
// reports the same validation error removeEventListener raises.
process.on("uncaughtException", (error) => {
  const err = error as Error & { code?: string };
  console.log("uncaught:", err.name, err.code);
});

const log: string[] = [];

// A stateful toString runs once per registration, so a second conversion at
// abort time would remove a different name and leave the listener behind.
let calls = 0;
const stateful = {
  toString() {
    return `ev${++calls}`;
  },
};
const statefulTarget = new EventTarget();
const statefulController = new AbortController();
statefulTarget.addEventListener(stateful as any, () => log.push("stateful"), {
  signal: statefulController.signal,
});
console.log("after addEventListener: toString calls =", calls);
statefulController.abort();
console.log("after abort: toString calls =", calls);
statefulTarget.dispatchEvent(new Event("ev1"));
console.log("after dispatch ev1: fired =", log.length);

// An abort during the type conversion runs the signal's hook before the
// registration has published the converted type: the hook is unlinked and
// released by that dispatch, so the registration must still finish safely
// and add the listener under the name its own conversion produced.
let coercingCalls = 0;
const coercingTarget = new EventTarget();
const coercingController = new AbortController();
const coercingLog: string[] = [];
coercingTarget.addEventListener(
  {
    toString() {
      const name = `ev${++coercingCalls}`;
      if (coercingCalls === 1) coercingController.abort();
      return name;
    },
  } as any,
  () => coercingLog.push("coercing"),
  { signal: coercingController.signal },
);
console.log("after abort during coercion: toString calls =", coercingCalls);
coercingTarget.dispatchEvent(new Event("ev1"));
coercingTarget.dispatchEvent(new Event("ev2"));
console.log("after dispatch ev1 and ev2: coercing fired =", coercingLog.length);

function attempt(label: string, fn: () => void): void {
  try {
    fn();
  } catch (error) {
    const err = error as Error & { code?: string };
    console.log(label, err.name, err.code);
  }
}

function turn(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function main(): Promise<void> {
  // An invalid listener throws from the registration; the hook Node already
  // registered still runs removeEventListener on abort and reports.
  const invalidTarget = new EventTarget();
  const invalidListener = new AbortController();
  attempt("invalid listener:", () => {
    invalidTarget.addEventListener("a", 123 as any, { signal: invalidListener.signal });
  });
  invalidListener.abort();
  console.log("invalid listener aborted");
  await turn();

  // A Symbol type reaches the hook unconverted.
  const symbolTarget = new EventTarget();
  const symbolType = new AbortController();
  attempt("symbol type:", () => {
    symbolTarget.addEventListener(Symbol("x") as any, () => {}, {
      signal: symbolType.signal,
    });
  });
  symbolType.abort();
  console.log("symbol type aborted");
  await turn();

  // A type whose toString throws is likewise left to the hook.
  const throwingTarget = new EventTarget();
  const throwingType = new AbortController();
  attempt("throwing type:", () => {
    throwingTarget.addEventListener(
      {
        toString() {
          throw new Error("boom");
        },
      } as any,
      () => {},
      { signal: throwingType.signal },
    );
  });
  throwingType.abort();
  console.log("throwing type aborted");
  await turn();
}

main();
