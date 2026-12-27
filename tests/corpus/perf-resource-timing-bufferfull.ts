import { performance } from "node:perf_hooks";

performance.setResourceTimingBufferSize(2);
const calls: string[] = [];
performance.addEventListener("resourcetimingbufferfull", (event) => {
  calls.push(`listener ${event.type} ${event.isTrusted} ${entries().length}`);
});
performance.onresourcetimingbufferfull = (event) => calls.push(`handler ${event.type}`);

function entries(): string[] {
  return performance.getEntriesByType("resource").map((entry) => entry.name);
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
const returned = resource("e");
console.log("sync", entries().join(","), calls.join(","), returned.name);

setImmediate(() => {
  console.log("drained", entries().join(","), calls.join(","));
  resource("f");
  setImmediate(() => {
    console.log("again", entries().join(","), calls.join(","));
  });
});
