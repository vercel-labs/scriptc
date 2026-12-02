// performance.measure.bind(perf_hooks.performance, name): the namespace
// member used as the bind this-argument is read once, at bind time, before
// the bound arguments; measure then runs with the bound name and the
// options the call supplies, and the timeline keeps the entry.
import * as perf_hooks from "node:perf_hooks";

const bound = performance.measure.bind(perf_hooks.performance, "bind-member");
const result = bound({ detail: "member-this" } as any);
console.log("measure", result.name, result.detail);
console.log("entries", performance.getEntriesByName("bind-member").length);
