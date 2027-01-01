// @requires-icu
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

// Intl.Segmenter's prototype methods belong to the class, not to the
// implementation behind one instance: the table-driven grapheme segmenter and
// the ICU one answer the same `segment`, `resolvedOptions` and Segments
// `containing` function values, as one prototype method is one value in Node.
// Each of two Workers checks the same identities on its own thread.

function report(label: string): string {
  const grapheme = new Intl.Segmenter();
  const word = new Intl.Segmenter("en", { granularity: "word" });
  const graphemeSegments = grapheme.segment("ab");
  const wordSegments = word.segment("a b");
  const words: string[] = [];
  for (const part of wordSegments) if (part.isWordLike === true) words.push(part.segment);
  return [
    label,
    grapheme.segment === word.segment,
    grapheme.resolvedOptions === word.resolvedOptions,
    graphemeSegments.containing === wordSegments.containing,
    grapheme.segment === grapheme.segment,
    words.join("|"),
  ].join(" ");
}

if (isMainThread) {
  console.log(report("main"));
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
    for (let index = 1; index <= 2; index++) console.log(await run(index));
    console.log(report("main"));
  })();
} else {
  parentPort!.postMessage(report(`worker ${workerData as number}`));
}
