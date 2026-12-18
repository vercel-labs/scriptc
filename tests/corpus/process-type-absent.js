// process.type is Electron's process kind; a Node process has no such
// member, so every spelling of the read answers undefined. Optional steps
// over the process global are plain reads (the global is always defined).
console.log(typeof process.type, process.type === undefined);
console.log(typeof process?.type, typeof globalThis.process?.type);
console.log(typeof process["type"], typeof process?.["type"]);
if (typeof process.type === "undefined") {
  console.log("not-electron");
}
