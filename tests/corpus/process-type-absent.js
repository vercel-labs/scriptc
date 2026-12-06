// process.type is Electron's process kind: Node has no such member, so
// reading it is undefined in every process — the environment detection
// bundlers emit (`typeof process.type !== "undefined"`) takes the
// non-Electron path.
console.log("type", typeof process.type, process.type === undefined);
if (typeof process.type === "undefined") {
  console.log("not-electron");
} else {
  console.log("electron", process.type);
}
