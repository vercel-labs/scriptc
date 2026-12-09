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

// A no-argument removal also clears the bridge's own tracking hooks. An
// island listener added afterwards must still reach the native registry;
// an 'exit' listener proves it without Node's own signal-after-removeAll
// quirk. The island entry has a NULL callback and the finalization callback
// is unset, so this also pins the distinct sentinel: it must be counted,
// listed, and run at exit.
process.removeAllListeners();
// A dynamically allocated event name crosses into the island helpers; the
// forwarded name must not leak (the sanitized RC audit checks the refcount).
const dynamic = ["SIG", "USR2"].join("");
console.log("dynamic", process.listenerCount(dynamic), process.listeners(dynamic).length);
process.removeAllListeners(dynamic);
island("listenExit", "island-exit");
const exits = process.listeners("exit");
console.log("exit", process.listenerCount("exit"), exits.length, typeof exits[0]);
