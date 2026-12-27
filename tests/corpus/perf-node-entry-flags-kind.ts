import { performance, timerify, PerformanceObserver, PerformanceEntry } from "node:perf_hooks";
import { inspect } from "node:util";

function stable(text: string): string {
  return text.replace(/\d+\.\d+/g, "<n>");
}

const seen: any[] = [];
const observer = new PerformanceObserver((list: any) => {
  const entries: any[] = list.getEntries();
  for (const entry of entries) seen.push(entry);
});
observer.observe({ entryTypes: ["mark", "function"] });
performance.mark("m", { startTime: 1 });
const timed = timerify(function add(...values: number[]) {
  return values.length;
});
timed(1, 2);
timed();
timed(9);
await new Promise((resolve) => setTimeout(resolve, 20));
observer.disconnect();

const mark: any = seen.filter((entry) => entry.entryType === "mark")[0];
const entries: any[] = seen.filter((entry) => entry.entryType === "function");
const two: any = entries.filter((entry) => entry.detail.length === 2)[0];
const none: any = entries.filter((entry) => entry.detail.length === 0)[0];
console.log("class", inspect(mark).split(" ")[0], inspect(two).split(" ")[0]);
console.log("name/type", two.name, two.entryType);
console.log("instanceof", mark instanceof PerformanceEntry, two instanceof PerformanceEntry);
console.log("toJSON", typeof two.toJSON, Object.keys(two.toJSON()).join(","));
const json = JSON.parse(JSON.stringify(two));
console.log("json", Object.keys(json).join(","), JSON.stringify(json.detail));
console.log("flags/kind", String(two.flags), String(two.kind), "flags" in two, "kind" in two);
console.log("detail", JSON.stringify(two.detail), Array.isArray(two.detail), JSON.stringify(none.detail));
console.log("args", two[0], two[1], two.detail[0] === two[0], two.detail[1] === two[1]);
console.log("two keys", JSON.stringify(Object.keys(two)), JSON.stringify(Object.getOwnPropertyNames(two)));
console.log("no keys", JSON.stringify(Object.keys(none)), JSON.stringify(Object.getOwnPropertyNames(none)));
console.log(
  "own",
  ["detail", "name", "entryType", "startTime", "duration", "workerStart"]
    .map((key) => `${key}:${Object.hasOwn(two, key)}`)
    .join(" "),
);
console.log("in", ["detail", "name", "workerStart"].map((key) => `${key}:${key in two}`).join(" "));

const pairSeen: any[] = [];
const pairObserver = new PerformanceObserver((list: any) => {
  const got: any[] = list.getEntries();
  for (const entry of got) pairSeen.push(entry);
});
pairObserver.observe({ entryTypes: ["function"] });
timed(7, 8);
timed(4);
await new Promise((resolve) => setTimeout(resolve, 20));
pairObserver.disconnect();
let doomed: any = pairSeen[0];
const keeper: any = pairSeen[1];
pairSeen.length = 0;
doomed = null;
console.log("survivor", keeper.name, keeper.entryType, JSON.stringify(keeper.detail), JSON.stringify(Object.keys(keeper)));

const cyclic: any = entries[2];
cyclic.detail.push(cyclic);
console.log("cycle", cyclic.detail.length, cyclic.detail[1] === cyclic, cyclic.detail[1].name);
seen.length = 0;
entries.length = 0;

const proto: any = Object.getPrototypeOf(two);
const base: any = Object.getPrototypeOf(proto);
const nameDescriptor: any = Object.getOwnPropertyDescriptor(base, "name");
const durationDescriptor: any = Object.getOwnPropertyDescriptor(base, "duration");
const nameGetter: any = nameDescriptor.get;
const durationGetter: any = durationDescriptor.get;
console.log("getters", nameGetter.call(two), nameGetter.call(mark), durationGetter.call(mark), durationGetter.call(two) >= 0);
try {
  nameGetter.call({});
  console.log("plain accepted");
} catch (error: any) {
  console.log("plain throws", error.name, error.code);
}
console.log("inspect body", JSON.stringify(stable(inspect(two))));
const created: any = Object.create(base);
try {
  nameGetter.call(created);
  console.log("created accepted");
} catch (error: any) {
  console.log("created throws", error.name, error.code);
}
const off: string = inspect(two, { customInspect: false });
console.log("custom off", off.startsWith("PerformanceNodeEntry {"), off.includes("'0': 1"), off.includes("'1': 2"));
const lookalike: any = Object.create(base);
Object.defineProperty(lookalike, "entryType", { value: "mark", enumerable: true });
Object.defineProperty(lookalike, "name", { value: "x", enumerable: true });
try {
  nameGetter.call(lookalike);
  console.log("lookalike accepted");
} catch (error: any) {
  console.log("lookalike throws", error.name, error.code);
}
two[Symbol.for("nodejs.util.inspect.custom")] = () => "own inspect";
console.log("own hook", inspect(two));
delete two[Symbol.for("nodejs.util.inspect.custom")];
two.toJSON = () => ({ marker: 42 });
console.log("override", JSON.stringify(stable(inspect(two))));
two.toJSON = function () {
  return this;
};
console.log("self toJSON", JSON.stringify(stable(inspect(two))));
delete two.toJSON;
two[Symbol.for("nodejs.util.inspect.custom")] = function () {
  return this;
};
console.log("self hook", JSON.stringify(stable(inspect(two)).split("\n")[0]));
console.log("inspect mark", JSON.stringify(stable(inspect(mark)).split("\n")[0]));

const timing: any = performance.nodeTiming;
console.log("nodeTiming", String(timing.flags), String(timing.kind), "flags" in timing, "kind" in timing, "detail" in timing);
