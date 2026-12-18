// node:http re-exports the WebSocket, CloseEvent and MessageEvent globals, so
// each spelling of a member constructs, reads readyState and its constants,
// answers instanceof, and names the same value as the global does.
import { CloseEvent, MessageEvent, WebSocket } from "node:http";
import * as http from "node:http";

const named = new WebSocket("ws://127.0.0.1:1/");
console.log("named", named.url, named.readyState, named.protocol, named.extensions, named.binaryType);
console.log(
  "constants",
  WebSocket.CONNECTING,
  WebSocket.OPEN,
  WebSocket.CLOSING,
  WebSocket.CLOSED,
  http.WebSocket.CONNECTING,
  http.WebSocket.OPEN,
  http.WebSocket.CLOSING,
  http.WebSocket.CLOSED,
);
const namespaced = new http.WebSocket("ws://127.0.0.1:1/");
console.log("namespace", namespaced.url, namespaced.readyState, namespaced.bufferedAmount);
console.log(
  "instanceof",
  named instanceof WebSocket,
  named instanceof http.WebSocket,
  namespaced instanceof WebSocket,
  namespaced instanceof http.WebSocket,
  {} instanceof WebSocket,
  ("ws" as unknown) instanceof WebSocket,
);
const held = http.WebSocket;
console.log(
  "identity",
  WebSocket === globalThis.WebSocket,
  http.WebSocket === WebSocket,
  held === WebSocket,
  WebSocket.prototype === globalThis.WebSocket.prototype,
  WebSocket.name,
  WebSocket.length,
);
console.log(
  "bracket",
  http["WebSocket"].OPEN,
  http["WebSocket"].CLOSED,
  new http["CloseEvent"]("close", { code: 7, wasClean: true }).code,
  new http["MessageEvent"]("m", { data: 2 }).data,
);

const message = new MessageEvent<{ id: number }>("ping", {
  data: { id: 7 },
  origin: "https://x.test",
  lastEventId: "9",
});
const close = new http.CloseEvent("close", { code: 1001, reason: "bye", wasClean: true });
console.log("message", message.type, JSON.stringify(message.data), message.origin, message.lastEventId);
console.log("close", close.type, close.code, close.reason, close.wasClean);
console.log(
  "event instanceof",
  message instanceof MessageEvent,
  message instanceof http.MessageEvent,
  close instanceof CloseEvent,
  close instanceof http.CloseEvent,
  message instanceof Event,
  close instanceof MessageEvent,
);

const seen: string[] = [];
await new Promise<void>(resolve => {
  named.addEventListener("error", event => {
    seen.push(`error:${event.type}:${event instanceof Event}`);
  });
  named.addEventListener("close", event => {
    if (event instanceof http.CloseEvent) {
      seen.push(
        `close:${event.code}:${JSON.stringify(event.reason)}:${event.wasClean}:${named.readyState}`,
      );
    }
    resolve();
  });
});
console.log("failed connect", seen.join(" "));

const order: number[] = [];
async function readOpen(): Promise<void> {
  const open = (await import("node:http")).WebSocket.OPEN;
  order.push(open);
}
order.push(10);
const pending = readOpen();
order.push(20);
await pending;
console.log("await order", order.join(","));

function trace(code: number): number {
  order.push(code);
  return code;
}
async function bracketOpen(): Promise<void> {
  const open = (await import("node:http"))["WebSocket"].OPEN;
  order.push(open);
}
async function bracketNew(): Promise<void> {
  const event = new (await import("node:http"))["CloseEvent"]("close", { code: trace(1001) });
  order.push(event.code);
}
order.length = 0;
order.push(10);
const pendingBracket = bracketOpen();
order.push(20);
await pendingBracket;
console.log("bracket static order", order.join(","));
order.length = 0;
order.push(10);
const pendingBracketNew = bracketNew();
order.push(20);
await pendingBracketNew;
console.log("bracket new order", order.join(","));

const calls: string[] = [];
const holder = {
  get mod(): typeof import("node:http") {
    calls.push("getter");
    return http;
  },
};
function httpNamespace(): typeof import("node:http") {
  calls.push("get");
  return http;
}
function failingHttpNamespace(): typeof import("node:http") {
  throw new Error("no http");
}
function httpArgument(): string {
  calls.push("arg");
  return "ws://127.0.0.1:1/";
}
console.log("receiver value", httpNamespace().WebSocket === WebSocket, calls.join(","));
calls.length = 0;
console.log("receiver static", httpNamespace().WebSocket.OPEN, calls.join(","));
calls.length = 0;
const fromCall = new (httpNamespace().WebSocket)(httpArgument());
console.log("receiver new", calls.join(","), fromCall.readyState);
calls.length = 0;
const fromBracket = new (httpNamespace()["CloseEvent"])("close", { code: 4, wasClean: true });
console.log("receiver bracket new", calls.join(","), fromBracket.code, fromBracket.wasClean);
calls.length = 0;
console.log("receiver instanceof", {} instanceof httpNamespace().WebSocket, calls.join(","));
calls.length = 0;
console.log("receiver typeof", typeof httpNamespace().WebSocket, calls.join(","));
calls.length = 0;
console.log("receiver getter", holder.mod.WebSocket === WebSocket, calls.join(","));
calls.length = 0;
console.log("receiver getter static", holder.mod["WebSocket"].OPEN, calls.join(","));
calls.length = 0;
console.log("getter bracket static", holder["mod"].WebSocket.OPEN, calls.length);
console.log("getter bracket both", holder["mod"]["WebSocket"].OPEN, calls.length);
console.log("getter bracket typeof", typeof holder["mod"]["MessageEvent"], calls.length);
console.log("getter bracket value", holder["mod"]["WebSocket"] === WebSocket, calls.length);
console.log("getter dot", holder.mod.WebSocket.OPEN, calls.length);
try {
  console.log("no throw", typeof failingHttpNamespace().WebSocket);
} catch (error) {
  console.log("receiver threw", (error as Error).message);
}
try {
  new (failingHttpNamespace()["WebSocket"])(httpArgument());
} catch (error) {
  console.log("receiver new threw", (error as Error).message);
}
order.length = 0;
order.push(10);
async function bracketTypeof(): Promise<void> {
  const kind = typeof (await import("node:http"))["WebSocket"];
  order.push(kind === "function" ? 1 : 2);
}
const pendingTypeof = bracketTypeof();
order.push(20);
await pendingTypeof;
console.log("bracket typeof order", order.join(","));
