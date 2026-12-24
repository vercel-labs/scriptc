// How performance entries print: util.inspect's PerformanceMark /
// PerformanceMeasure form (a nested inspect of toJSON() one level
// shallower), JSON.stringify through toJSON, and toJSON itself.
import { formatWithOptions, inspect } from "node:util";
import { performance, type PerformanceEntry } from "node:perf_hooks";

const mark = performance.mark("load", { startTime: 1.5, detail: { a: { b: { c: 1 } } } });
const measure = performance.measure("load-done", { start: "load", end: 4 });
console.log(mark);
console.log(measure);
console.log([mark, measure]);
console.log({ first: mark });
console.log({ deep: { deeper: { deepest: mark } } });
console.log(inspect(mark, { depth: 0 }));
console.log(inspect(mark, { depth: Infinity }));
console.log(`${inspect(measure)}`.split("\n").length);

console.log(String(mark), `${measure}`, mark.toString(), "entry: " + measure);
console.log(JSON.stringify(mark));
console.log(JSON.stringify(performance.getEntries()));
console.log(JSON.stringify({ entries: performance.getEntriesByType("measure") }, null, 2));
console.log(mark.toJSON());
console.log(Object.keys(mark.toJSON()));

// Entries flow through typed collections like any record.
const byName = new Map<string, PerformanceEntry>();
for (const entry of performance.getEntries()) byName.set(entry.name, entry);
console.log([...byName.keys()], byName.get("load-done")!.duration);
const total = performance
  .getEntriesByType("measure")
  .reduce((sum, entry) => sum + entry.duration, 0);
console.log(total);
const dynMark: any = mark;
console.log(inspect({ dynMark }, { depth: 0 }));
console.log(inspect({ dynMark }, { depth: 1 }));
console.log(inspect({ dynMark }, { depth: 2 }));
console.log(inspect({ dynMark }, { depth: 3 }));
console.log(inspect({ a: { dynMark } }, { depth: 2 }));
console.log(inspect({ a: { dynMark } }, { depth: 3 }));
console.log(inspect({ a: { b: { dynMark } } }, { depth: 3 }));
console.log(inspect([dynMark], { depth: 2 }));
console.log(inspect({ dynMark }, { depth: null }));
console.log(formatWithOptions({ depth: 2 }, "%o", { dynMark }));
console.log(formatWithOptions({ depth: 2 }, "%O", { dynMark }));
console.log(formatWithOptions({ depth: 4 }, "%s", { dynMark }));
Error.stackTraceLimit = 0;
const cycleMark: any = performance.mark("cycle", { startTime: 2, detail: { kept: 1 } });
const cycleErr: any = new Error("cycle boom");
cycleErr.mark = cycleMark;
const cyclic: any = { err: cycleErr };
cyclic.self = cyclic;
console.log(inspect(cyclic, { depth: null }));
const around: any = { mark: cycleMark, tail: { marker: "t" } };
around.tail.around = around;
console.log(inspect(around, { depth: Infinity }));
console.log(inspect(around, { depth: 1 }));
