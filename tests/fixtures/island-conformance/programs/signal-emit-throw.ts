// Signal listeners registered by a package: process.emit('<signal>') is
// Node's emit, so a throw inside a listener reaches the caller of
// process.emit (it is not an uncaught exception), and the listeners that
// ran before it keep their effects.
import { onQuiet, onThrow } from "process-signal";

const log: string[] = [];
onQuiet(log);
onThrow("boom");
try {
  process.emit("SIGUSR2");
} catch (error) {
  console.log("caught", (error as Error).message, log.join(","));
}
process.exit(0);
