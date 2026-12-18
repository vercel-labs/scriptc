// process.send/process.connected/process.disconnect and the 'message' and
// 'disconnect' events across a forked IPC child: the parent's channel is
// connected on spawn, a send answers true, the child's reply carries its
// own connected state, and the child's disconnect clears connected on both
// sides before the child exits.
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
const childPath = fileURLToPath(new URL(`./child.${extension}`, import.meta.url));
const child = fork(childPath, [], {
  execArgv: [],
  stdio: ["ignore", "inherit", "inherit", "ipc"],
});

const connected = child.connected;
// The parent and the child share the inherited stdout. Every parent line is
// held until the child exits, after its last write, so the summary order does
// not depend on how the two processes are scheduled.
const pending: string[] = [];
child.once("message", (message: { connected: boolean; echo: string }) => {
  pending.push(`reply ${message.echo} ${message.connected}`);
});
child.once("disconnect", () => {
  pending.push(`parent disconnect ${child.connected}`);
});
child.once("exit", (code) => {
  // 'exit' can run before a queued 'disconnect' from the closing IPC
  // channel; one macrotask lets it land so the summary is the same either
  // way.
  setTimeout(() => {
    console.log("parent connected", connected);
    console.log("send", sent);
    for (const line of pending) console.log(line);
    console.log("parent exit", code);
  }, 20);
});
const sent = child.send({ kind: "ping" });
