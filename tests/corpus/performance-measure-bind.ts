// performance.measure.bind(performance, ...): Node evaluates the bound
// arguments at bind time, runs measure with them at each call, and answers
// the new PerformanceMeasure, which the timeline keeps.
const bound = performance.measure.bind(performance, "bound", {
  start: 0,
  end: 1,
  detail: { tag: "x" },
});
const entry = bound();
console.log(entry.name, entry.entryType, entry.startTime, entry.duration, entry.detail.tag);

const partial = performance.measure.bind(performance, "partial");
const later = partial({ start: 0, end: 2 });
console.log(later.name, later.entryType, later.startTime, later.duration);

const direct = performance.measure("direct", { start: 0, end: 3 });
console.log(direct.name, direct.startTime, direct.duration);
console.log(performance.getEntriesByName("bound").length, performance.getEntriesByName("partial").length);
