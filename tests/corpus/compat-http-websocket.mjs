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
