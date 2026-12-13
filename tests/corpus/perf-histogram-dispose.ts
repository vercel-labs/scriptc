import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks";

const histogram = monitorEventLoopDelay({ resolution: 1 });
const dispose = histogram[Symbol.dispose];
console.log("typeof", typeof dispose, "same", dispose === histogram[Symbol.dispose]);
console.log("name", dispose.name, "length", dispose.length);
console.log("member", Symbol.dispose in histogram, Reflect.has(histogram, Symbol.dispose), Object.hasOwn(histogram, Symbol.dispose));

const observer = {
  called: false,
  disable(): number {
    observer.called = true;
    return 42;
  },
};
dispose.call(observer);
console.log("borrowed", observer.called);

console.log("enable", histogram.enable());
histogram[Symbol.dispose]();
console.log("after dispose", histogram.disable(), histogram.enable());

histogram.enable();
for (let turn = 0; turn < 100 && histogram.count === 0; turn++) {
  await new Promise((resolve) => setTimeout(resolve, 5));
}
const sampled = histogram.count;
histogram[Symbol.dispose]();
await new Promise((resolve) => setTimeout(resolve, 20));
console.log("sampled", sampled > 0, "frozen", histogram.count === sampled);
histogram[Symbol.dispose]();
histogram[Symbol.dispose]();
console.log("disposing twice", histogram.disable());

const outer = monitorEventLoopDelay({ resolution: 1 });
{
  using scoped = outer;
  scoped.enable();
  for (let turn = 0; turn < 100 && scoped.count === 0; turn++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  console.log("scoped sampled", scoped.count > 0, "running", scoped.disable());
  scoped.enable();
}
console.log("after the block", outer.disable(), outer.count > 0);

function throwInside(histogram: IntervalHistogram): void {
  using scoped = histogram;
  scoped.enable();
  throw new Error("leaving the scope");
}
const thrown = monitorEventLoopDelay({ resolution: 1 });
try {
  throwInside(thrown);
} catch (error) {
  console.log("caught", (error as Error).message, "running", thrown.disable());
}
