// @env: NODE_NO_WARNINGS=1
// Node reads NODE_NO_WARNINGS once at startup, so deleting it at run time
// keeps the default report out; listeners still run for every warning.
console.log("count", process.listenerCount("warning"));
delete process.env.NODE_NO_WARNINGS;
console.log("deleted", process.env.NODE_NO_WARNINGS);
process.on("warning", (warning) => {
  console.log("listener", warning.name, warning.message, warning.code ?? "no code");
});
process.emitWarning("deleted at run time", "CustomWarning", "C2");
setTimeout(() => console.log("done"), 5);
