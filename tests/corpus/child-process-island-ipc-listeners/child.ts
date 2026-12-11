import { callSync } from "@scriptc/node";

const onMessage = (message: unknown): void => {
  console.log("native message", typeof message);
};
const onDisconnect = (): void => {
  console.log("native disconnect");
};
process.on("message", onMessage);
process.on("disconnect", onDisconnect);

callSync("./island.cjs", "listen");

console.log("count", process.listenerCount("message"), process.listeners("message").length);
console.log(
  "disconnect",
  process.listenerCount("disconnect"),
  process.listeners("disconnect").length,
);

process.removeAllListeners("message");
console.log("message removed", process.listenerCount("message"), process.listeners("message").length);
console.log("disconnect kept", process.listenerCount("disconnect"));

process.removeAllListeners("disconnect");
console.log(
  "disconnect removed",
  process.listenerCount("disconnect"),
  process.listeners("disconnect").length,
);
