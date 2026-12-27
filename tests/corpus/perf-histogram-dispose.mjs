import { monitorEventLoopDelay } from "node:perf_hooks";

const histogram = monitorEventLoopDelay({ resolution: 1 });
const dispose = histogram[Symbol.dispose];
console.log("member", Symbol.dispose in histogram, Reflect.has(histogram, Symbol.dispose), Object.hasOwn(histogram, Symbol.dispose));
console.log("answer", dispose.call(histogram));
console.log("again", histogram[Symbol.dispose]());

const other = monitorEventLoopDelay({ resolution: 1 });
other.enable();
console.log("other answer", dispose.call(other), "still running", other.disable());

const observer = {
  called: false,
  disable() {
    this.called = true;
    return 42;
  },
};
console.log("plain", dispose.call(observer), "called", observer.called);
const unbound = histogram[Symbol.dispose];
try { dispose.call({}); } catch (error) { console.log("missing", error.name, error.message); }
try { dispose.call(null); } catch (error) { console.log("null", error.name, error.message); }
try { dispose.call(undefined); } catch (error) { console.log("undefined", error.name, error.message); }
try { unbound(); } catch (error) { console.log("unbound", error.name, error.message); }

const shadowed = monitorEventLoopDelay({ resolution: 1 });
shadowed.enable();
shadowed[Symbol.dispose] = () => {
  console.log("shadow ran");
  return 42;
};
shadowed[Symbol.dispose]();
console.log("shadow running", shadowed.disable(), Object.hasOwn(shadowed, Symbol.dispose));
delete shadowed[Symbol.dispose];
shadowed.enable();
shadowed[Symbol.dispose]();
console.log("restored", typeof shadowed[Symbol.dispose], shadowed.disable(), Object.hasOwn(shadowed, Symbol.dispose));

histogram.enable();
for (let turn = 0; turn < 100 && histogram.count === 0; turn++) {
  await new Promise((resolve) => setTimeout(resolve, 5));
}
const sampled = histogram.count;
histogram[Symbol.dispose]();
await new Promise((resolve) => setTimeout(resolve, 20));
console.log("sampled", sampled > 0, "frozen", histogram.count === sampled);

const first = monitorEventLoopDelay({ resolution: 1 });
const second = monitorEventLoopDelay({ resolution: 1 });
first.enable();
second.enable();
try {
  {
    using outer = first;
    using middle = {
      [Symbol.dispose]() {
        console.log("middle sees", first.disable(), second.disable());
      },
    };
    using inner = second;
    throw new Error("leaving all three");
  }
} catch (error) {
  console.log("lifo", error.message);
}
console.log("after", first.disable(), second.disable());
