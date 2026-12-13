// The buffer-full drain's passes: raising the limit before the drain lets
// Node copy the same held entry in until the timeline fills, firing the
// event once per pass, and the latch stays set while listeners run, so a
// resource a listener marks joins the batch it was dispatched for.
import { performance } from "node:perf_hooks";

class Listener {
  handleEvent(event: { type: string; isTrusted: boolean }) {
    if (phase === "resize") events.push(`object ${event.type} ${event.isTrusted}`);
  }
}
const events: string[] = [];
let phase = "resize";

function entries(): string {
  return performance.getEntriesByType("resource").map((entry) => entry.name).join(",");
}

function resource(name: string) {
  performance.markResourceTiming({ startTime: 0, endTime: 1 }, name, "fetch", {}, "", {}, 200);
}

performance.addEventListener("resourcetimingbufferfull", new Listener());
performance.addEventListener("resourcetimingbufferfull", () => {
  if (phase === "resize") events.push(`resize ${entries()}`);
});
performance.setResourceTimingBufferSize(1);
resource("A");
resource("B");
performance.setResourceTimingBufferSize(4);
console.log("resize sync", JSON.stringify(entries()), events.join(","));

setImmediate(() => {
  const listed = performance.getEntriesByType("resource");
  console.log("resize after", entries(), events.join(","), listed[1] === listed[2]);

  phase = "batch";
  events.length = 0;
  performance.clearResourceTimings();
  performance.setResourceTimingBufferSize(0);
  performance.addEventListener("resourcetimingbufferfull", () => {
    events.push(`zero ${JSON.stringify(entries())}`);
    resource("m");
  });
  resource("a");
  console.log("zero sync", JSON.stringify(entries()), events.join(","));
  setImmediate(() => {
    console.log("zero check", JSON.stringify(entries()), events.join(","));
  });
});
