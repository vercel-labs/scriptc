import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

// Intl.Segmenter's prototype methods read as values: `segmenter.segment` and
// `segmenter.resolvedOptions` each answer one function value whose identity,
// name and arity hold across reads. The members belong to the class, so six
// Workers run one after another, each reading both members and segmenting a
// string: storage that a process fills once per thread and never bounds would
// run out of room long before the last worker starts.

function report(label: string, index: number): string {
  const segmenter = new Intl.Segmenter();
  const segment = segmenter.segment;
  const resolve = segmenter.resolvedOptions;
  const parts: string[] = [];
  for (const part of segmenter.segment(`a\u0301b${index}`)) parts.push(part.segment);
  const options = segmenter.resolvedOptions();
  return [
    label,
    typeof segment,
    segment === segmenter.segment,
    segment.name,
    segment.length,
    resolve.name,
    resolve === segmenter.resolvedOptions,
    parts.join("|"),
    options.granularity,
    options.locale.length > 0,
  ].join(" ");
}

// An Error whose `name` is a Symbol: reading it as text throws, so the brand
// check must still name its receiver and raise its own TypeError.
class SymbolNamedError extends Error {
  override get name(): any {
    return Symbol("weird");
  }
}

// An Error whose `name` getter throws: the text cannot be built at all, and
// the brand check must answer its own TypeError instead of that throw.
class ThrowingNameError extends Error {
  override get name(): any {
    throw new Error("name boom");
  }
}

if (isMainThread) {
  console.log(report("main", 0));
  // The method value on a receiver of another class raises the class's
  // TypeError. A receiver whose text cannot be produced without running
  // program code that throws (an Error whose name is a Symbol) still gets
  // that TypeError, not a crash and not the getter's own throw.
  const prefix = "Method Intl.Segmenter.prototype.segment called on incompatible receiver ";
  const rejects = (label: string, receiver: any): void => {
    try {
      (new Intl.Segmenter().segment as any).call(receiver);
      console.log(label, "no throw");
    } catch (error) {
      console.log(label, error instanceof TypeError, (error as Error).message.startsWith(prefix));
    }
  };
  const symbolNamed = new SymbolNamedError("boom");
  rejects("symbol name receiver", symbolNamed);
  rejects("throwing name receiver", new ThrowingNameError("m"));
  rejects("number receiver", 42);
  // An exit handler reads the methods again after the runtime's own cleanup
  // ran: the value it boxes must be released too, not left to the audit.
  process.on("exit", () => {
    const late = new Intl.Segmenter();
    console.log("exit", typeof late.segment, late.segment.name);
  });
  const run = (index: number): Promise<string> =>
    new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: index });
      let answer = "";
      worker.on("message", (value: string) => {
        answer = value;
      });
      worker.on("error", reject);
      worker.on("exit", () => resolve(answer));
    });
  void (async () => {
    for (let index = 1; index <= 6; index++) console.log(await run(index));
    console.log(report("main", 7));
  })();
} else {
  const index = workerData as number;
  parentPort!.postMessage(report(`worker ${index}`, index));
}
