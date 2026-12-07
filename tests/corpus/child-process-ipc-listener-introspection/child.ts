process.on("message", (message: { kind: string }) => {
  console.log("listener", message.kind.toUpperCase());
});
const onDisconnect = (): void => {};
process.on("disconnect", onDisconnect);

const listeners = process.listeners("message");
console.log("count", process.listenerCount("message"), listeners.length, typeof listeners[0]);
const redispatch = listeners[0] as unknown as (message: unknown) => void;
for (const message of [{ kind: "ok" }, { kind: 123 }, {}]) {
  try {
    redispatch(message);
  } catch {
    console.log("threw");
  }
}
console.log(
  "disconnect",
  process.listenerCount("disconnect"),
  process.listeners("disconnect").length,
);
process.removeAllListeners("message");
console.log(
  "message removed",
  process.listenerCount("message"),
  process.listeners("message").length,
);
process.removeAllListeners();
console.log("all removed", process.listenerCount("disconnect"), process.listeners("disconnect").length);
