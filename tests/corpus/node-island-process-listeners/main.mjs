// @requires-libnode
// process.listeners/listenerCount/removeAllListeners after a Node island
// loads: Node's `process` is the one registry for the events it raises, so
// the members must answer the listeners that are active there (a native
// listener registered before the island loads is moved onto it), while the
// signal registry stays native with island listeners at their positions.
import { callSync } from "@scriptc/node";

const island = (name, signal, label) => callSync("./process.cjs", name, signal, label);

const nativeRejection = () => {};
process.on("unhandledRejection", nativeRejection);
console.log(
  "before island",
  process.listenerCount("unhandledRejection"),
  process.listeners("unhandledRejection").length,
  typeof process.listeners("unhandledRejection")[0],
);

const nativeSignal = () => console.log("native signal");
process.on("SIGUSR2", nativeSignal);
island("listen", "SIGUSR2", "isa");
console.log(
  "after island rejection",
  process.listenerCount("unhandledRejection"),
  process.listeners("unhandledRejection").length,
  typeof process.listeners("unhandledRejection")[0],
);
const signals = process.listeners("SIGUSR2");
console.log(
  "signal",
  process.listenerCount("SIGUSR2"),
  signals.length,
  signals.map((fn) => typeof fn).join(","),
);

process.kill(process.pid, "SIGUSR2");
await new Promise((resolve) => setTimeout(resolve, 50));

process.removeAllListeners("unhandledRejection");
console.log(
  "rejection removed",
  process.listenerCount("unhandledRejection"),
  process.listeners("unhandledRejection").length,
);
process.removeAllListeners("SIGUSR2");
console.log(
  "signal removed",
  process.listenerCount("SIGUSR2"),
  process.listeners("SIGUSR2").length,
);
