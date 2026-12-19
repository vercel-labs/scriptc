// A resource-timing buffer-full handler that grows the buffer: the held
// entries are drained once, in order, and each lands in the timeline one
// time. A drain that recopies from the start of the held list duplicates
// them.
import { performance } from "node:perf_hooks";

performance.setResourceTimingBufferSize(2);
const calls: string[] = [];
performance.addEventListener("resourcetimingbufferfull", () => {
  calls.push(`full ${performance.getEntriesByType("resource").length}`);
  performance.setResourceTimingBufferSize(6);
});

function entries(): string {
  return performance.getEntriesByType("resource").map((entry) => entry.name).join(",");
}

function resource(name: string) {
  return performance.markResourceTiming(
    { startTime: 0, endTime: 1, encodedBodySize: 1, decodedBodySize: 1 },
    name,
    "fetch",
    {},
    "",
    {},
    200,
  );
}

resource("a");
resource("b");
resource("c");
resource("d");
resource("e");
console.log("sync", entries(), calls.join("|"));

setImmediate(() => {
  console.log("drained", entries(), calls.join("|"));
  resource("f");
  setImmediate(() => console.log("again", entries(), calls.join("|")));
});
