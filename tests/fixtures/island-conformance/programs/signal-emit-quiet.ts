// A signal listener registered by a package that does not throw: emit
// delivers to it and answers true.
import { onQuiet } from "process-signal";

const log: string[] = [];
onQuiet(log);
console.log("quiet", process.emit("SIGUSR2"), log.join(","));
