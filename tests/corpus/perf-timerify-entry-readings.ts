// A timerified call's entry is a PerformanceNodeEntry: its readings live
// behind the prototype getters (name, entryType, startTime, duration on
// PerformanceEntry.prototype, detail on PerformanceNodeEntry.prototype) and
// only the call's arguments are own properties. Recording a call with no
// observer watching must still build that entry.
import { performance, timerify, PerformanceObserver, PerformanceEntry } from "node:perf_hooks";

const add = timerify((a: number, b: number) => a + b);
console.log("unobserved", add(1, 2), add(-1, 1));

const seen: any[] = [];
const observer = new PerformanceObserver((list: any) => {
  for (const entry of list.getEntries()) seen.push(entry);
});
observer.observe({ entryTypes: ["function"] });
const count = performance.timerify(function tally(...values: number[]) {
  return values.length;
});
count(4, 5);
await new Promise((resolve) => setTimeout(resolve, 20));
observer.disconnect();

const entry: any = seen[0];
const proto: any = Object.getPrototypeOf(entry);
const base: any = Object.getPrototypeOf(proto);
const nameGetter: any = (Object.getOwnPropertyDescriptor(base, "name") as any).get;
const durationGetter: any = (Object.getOwnPropertyDescriptor(base, "duration") as any).get;
const detailGetter: any = Object.getOwnPropertyDescriptor(proto, "detail");
console.log("readings", entry.name, entry.entryType, typeof entry.startTime, durationGetter.call(entry) >= 0);
console.log("detail", JSON.stringify(entry.detail), entry[0], entry[1], entry.detail[0] === entry[0]);
console.log("instanceof", entry instanceof PerformanceEntry);
console.log(
  "protos",
  Object.hasOwn(base, "name"),
  Object.hasOwn(proto, "name"),
  Object.hasOwn(proto, "detail"),
  JSON.stringify(detailGetter.enumerable),
);
console.log("getters", nameGetter.call(entry));
console.log("own", JSON.stringify(Object.keys(entry)), JSON.stringify(Object.getOwnPropertyNames(entry)));
console.log("missing", "name" in entry, Object.hasOwn(entry, "name"), Object.hasOwn(entry, "detail"));
console.log("toJSON", typeof entry.toJSON, Object.keys(entry.toJSON()).join(","));
try {
  nameGetter.call({});
  console.log("plain accepted");
} catch (error: any) {
  console.log("plain throws", error.name, error.code);
}
