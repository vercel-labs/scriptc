// @requires-icu
// A long-lived WeakMap cache keyed by Intl formatters whose values name the
// key (the shape a component cache has): once the loop drops its own
// reference, each formatter must be collected with its entry. If the
// formatter handles are not traced for the weak-key analysis, the entries
// pin their formatters and the loop's memory grows without bound.
function fillCache(): void {
  const cache = new WeakMap<Intl.NumberFormat, { fmt: Intl.NumberFormat }>();
  for (let i = 0; i < 12000; i++) {
    const fmt = new Intl.NumberFormat("en-US", { minimumFractionDigits: i % 5 });
    cache.set(fmt, { fmt });
    if (i % 500 === 0) fmt.format(1.5);
  }
}
// heapUsed is the live-bytes figure (under AddressSanitizer it is the
// sanitizer's in-use accounting, which does not count its quarantine), so a
// correctly reclaimed loop leaves a few hundred KB while a leak leaves tens
// of MB for these 12000 formatters.
const before = process.memoryUsage().heapUsed;
fillCache();
const after = process.memoryUsage().heapUsed;
console.log("bounded", after - before < 6 * 1024 * 1024);
