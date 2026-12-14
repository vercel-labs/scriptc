// @normalize-pid
// @env: NODE_NO_WARNINGS=0
// Node reads NODE_NO_WARNINGS once at startup, so assigning it at run time
// leaves the default report in place; listeners still run for every warning.
console.log("count", process.listenerCount("warning"));
process.env.NODE_NO_WARNINGS = "1";
console.log("assigned", process.env.NODE_NO_WARNINGS, process.listenerCount("warning"));
process.on("warning", (warning) => {
  console.log("listener", warning.name, warning.message, warning.code ?? "no code");
});
process.emitWarning("assigned at run time", "CustomWarning", "C1");
setTimeout(() => console.log("done"), 5);
