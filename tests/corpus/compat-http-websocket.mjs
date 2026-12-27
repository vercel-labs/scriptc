// node:http re-exports the WebSocket, CloseEvent and MessageEvent globals, so
// each spelling of a member is the same value, constructs, reads readyState
// and its constants, and answers instanceof as the global does.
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
  "ws" instanceof WebSocket,
);
const held = http.WebSocket;
console.log(
  "identity",
  WebSocket === globalThis.WebSocket,
  CloseEvent === globalThis.CloseEvent,
  MessageEvent === globalThis.MessageEvent,
  http.WebSocket === WebSocket,
  http.CloseEvent === CloseEvent,
  http.MessageEvent === MessageEvent,
  http["WebSocket"] === WebSocket,
  held === WebSocket,
);
console.log("names", WebSocket.name, WebSocket.length, CloseEvent.name, MessageEvent.name);
console.log(
  "bracket",
  http["WebSocket"].OPEN,
  http["WebSocket"].CLOSED,
  new http["CloseEvent"]("close", { code: 7, wasClean: true }).code,
  new http["MessageEvent"]("m", { data: 2 }).data,
);

const message = new MessageEvent("ping", { data: { id: 7 }, origin: "https://x.test", lastEventId: "9" });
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

const seen = [];
await new Promise(resolve => {
  named.addEventListener("error", event => {
    seen.push(`error:${event.type}:${event instanceof Event}`);
  });
  named.addEventListener("close", event => {
    seen.push(
      `close:${event.code}:${JSON.stringify(event.reason)}:${event.wasClean}:${named.readyState}`,
    );
    resolve();
  });
});
console.log("failed connect", seen.join(" "));

const order = [];
async function readOpen() {
  const open = (await import("node:http")).WebSocket.OPEN;
  order.push(open);
}
order.push(10);
const pending = readOpen();
order.push(20);
await pending;
console.log("await order", order.join(","));

function trace(code) {
  order.push(code);
  return code;
}
async function bracketOpen() {
  const open = (await import("node:http"))["WebSocket"].OPEN;
  order.push(open);
}
async function bracketNew() {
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

const calls = [];
const holder = {
  get mod() {
    calls.push("getter");
    return http;
  },
};
function httpNamespace() {
  calls.push("get");
  return http;
}
function maybeHttp(fail) {
  if (fail) throw new Error("no http");
  return http;
}
function httpArgument() {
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
  console.log("no throw", typeof maybeHttp(true).WebSocket);
} catch (error) {
  console.log("receiver threw", error.message);
}
try {
  new (maybeHttp(true)["WebSocket"])(httpArgument());
} catch (error) {
  console.log("receiver new threw", error.message);
}
order.length = 0;
order.push(10);
async function bracketTypeof() {
  const kind = typeof (await import("node:http"))["WebSocket"];
  order.push(kind === "function" ? 1 : 2);
}
const pendingTypeof = bracketTypeof();
order.push(20);
await pendingTypeof;
console.log("bracket typeof order", order.join(","));
