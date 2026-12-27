const seen = [];
const record = (worker) => seen.push(worker.threadId);
process.on("worker", record);
function register(listener) {
  process.on("worker", listener);
  return process.listenerCount("worker");
}
function remove(listener) {
  process.off("worker", listener);
  return process.listenerCount("worker");
}
try {
  console.log("on", register(1));
} catch (error) {
  console.log("non-function on", error.code, error.name);
}
try {
  console.log("off", remove("nope"));
} catch (error) {
  console.log("non-function off", error.code, error.name);
}
console.log("emit", process.emit("worker", { threadId: 7 }), seen.join(","));
