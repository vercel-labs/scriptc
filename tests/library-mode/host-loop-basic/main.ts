// Parity driver: the same fixture program run as an ordinary Node/scriptc
// executable. Its output must equal the host-loop probe's log lines.
// The drive starts in a macrotask so the module-loading checkpoint (which
// drains promise jobs before ticks exactly once at ESM startup) is over;
// the export-call checkpoint under test is the ordinary one.
import { drain, later, refresh, start } from "./lib.ts";

setImmediate(async () => {
  start();
  await Promise.resolve();
  drain();

  await new Promise<void>((resolve) => {
    setTimeout(resolve, 5);
  });
  drain();

  later();
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
  drain();

  await refresh();
  drain();
});
