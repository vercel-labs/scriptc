// process.listeners/listenerCount/removeAllListeners over the process event
// families this runtime registers: signals, exit/beforeExit, the rejection
// and exception events, and warning. A once registration answers its
// original listener, an unknown event answers [] / 0, and the no-argument
// removal clears every family.
const onTerm = (): void => {};
const secondTerm = (): void => {};
process.on("SIGTERM", onTerm);
process.once("SIGTERM", secondTerm);
const terms = process.listeners("SIGTERM");
console.log(
  "signal",
  process.listenerCount("SIGTERM"),
  terms.length,
  terms[0] === onTerm,
  terms[1] === secondTerm,
);
process.removeAllListeners("SIGTERM");
console.log("signal after", process.listenerCount("SIGTERM"));

const onExit = (_code: number): void => {};
process.on("exit", onExit);
const exits = process.listeners("exit");
console.log("exit", process.listenerCount("exit"), exits.length, exits[0] === onExit);
process.removeAllListeners("exit");
console.log("exit after", process.listenerCount("exit"));

const onRejection = (): void => {};
process.on("unhandledRejection", onRejection);
const rejections = process.listeners("unhandledRejection");
console.log(
  "rejection",
  process.listenerCount("unhandledRejection"),
  rejections.length,
  rejections[0] === onRejection,
);
process.removeAllListeners("unhandledRejection");
console.log("rejection after", process.listenerCount("unhandledRejection"));

console.log("unknown", process.listenerCount("nope"), process.listeners("nope").length);
process.removeAllListeners();
console.log("all", process.listenerCount("warning"));
