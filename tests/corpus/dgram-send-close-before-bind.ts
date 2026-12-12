// A close() issued while a send waits for its implicit bind is queued behind
// the bind, as Node queues it: the socket still emits 'listening', the send's
// address stage runs against the closed handle and calls nothing back, and
// 'close' follows.
import * as dgram from "node:dgram";

const log: string[] = [];
const sender = dgram.createSocket("udp4");
sender.on("listening", () => log.push("listening"));
sender.on("close", () => log.push("closed"));
sender.send("x", 9, "127.0.0.1", () => log.push("callback"));
sender.close();
process.nextTick(() => log.push("tick"));
queueMicrotask(() => log.push("micro"));
setTimeout(() => console.log(log.join(" ")), 30);
