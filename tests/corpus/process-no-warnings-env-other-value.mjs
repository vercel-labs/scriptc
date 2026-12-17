// @env: NODE_NO_WARNINGS=10
// @normalize-pid
// Only the exact value "1" silences the default report: with any other value
// (including one that merely starts with "1") the warning is reported on
// stderr, compared here without the process id, and listeners run as usual.
process.on("warning", (warning) => console.log("listener", warning.name, warning.message));
process.emitWarning("reported warning", "CustomWarning");
setTimeout(() => console.log("done"), 5);
