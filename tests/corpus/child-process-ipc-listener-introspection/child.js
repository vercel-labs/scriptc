const onMessage = () => {};
const onDisconnect = () => {};
process.on("message", onMessage);
process.on("disconnect", onDisconnect);
console.log(
  "before",
  process.listenerCount("message"),
  process.listeners("message").length,
  process.listenerCount("disconnect"),
  process.listeners("disconnect").length,
);
process.removeAllListeners("message");
console.log(
  "message removed",
  process.listenerCount("message"),
  process.listeners("message").length,
  process.listenerCount("disconnect"),
);
process.removeAllListeners();
console.log(
  "all removed",
  process.listenerCount("message"),
  process.listenerCount("disconnect"),
  process.listeners("disconnect").length,
);
