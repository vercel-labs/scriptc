// performance.measure.bind(perf, name) with the imported performance binding
// as the this-argument: the binding is read once, at bind time, before the
// bound arguments; measure then runs with the bound name and the options the
// call supplies, and the timeline keeps the entry.
import { performance as perf } from "node:perf_hooks";

const bound = perf.measure.bind(perf, "bind-import");
const result = bound({ detail: "import-this" } as any);
console.log("measure", result.name, result.detail);
console.log("entries", perf.getEntriesByName("bind-import").length);
