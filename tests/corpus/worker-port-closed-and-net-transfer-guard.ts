import { readFileSync } from "node:fs";
import * as net from "node:net";
import * as tls from "node:tls";
import { MessageChannel, MessagePort, receiveMessageOnPort } from "node:worker_threads";

const { port1 } = new MessageChannel();
port1.close();
console.log("post to closed port:", port1.postMessage("x"));
console.log("receive on closed port:", receiveMessageOnPort(port1));

const attempt = (port: MessagePort, label: string, handles: object[]): void => {
  try {
    port.postMessage("payload", handles);
    console.log(label, "transferred");
  } catch (error) {
    const e = error as Error & { code?: string | number };
    const code = typeof e.code === "string" ? e.code : "";
    console.log(label, e.constructor.name, code, JSON.stringify(e.message));
  }
};

const post = (label: string, handles: object[]): void => attempt(port1, label, handles);

post("idle socket", [new net.Socket()]);
post("unlistened server", [net.createServer()]);
const bound = new net.BoundSocket({ port: 0 });
bound.close();
post("closed bound socket", [bound]);
post("socket then plain object", [new net.Socket(), {}]);
post("plain object then socket", [{}, new net.Socket()]);
const twice = new net.Socket();
post("socket twice", [twice, twice]);
const closedPort = new MessageChannel();
closedPort.port1.close();
post("socket then detached port", [new net.Socket(), closedPort.port1]);

const live = new MessageChannel();
attempt(live.port1, "socket then source port", [new net.Socket(), live.port1]);
attempt(live.port1, "source port then socket", [live.port1, new net.Socket()]);
live.port1.close();
live.port2.close();

const server = net.createServer();
server.listen(0, () => {
  const address = server.address() as net.AddressInfo;
  const client = net.connect(address.port, "127.0.0.1");
  const cert = readFileSync("tests/fixtures/server/certs/localhost.pem");
  const key = readFileSync("tests/fixtures/server/certs/localhost-key.pem");
  server.once("connection", (raw) => {
    const wrapped = new tls.TLSSocket(raw, { isServer: true, cert, key });
    attempt(port1, "untouched tls socket", [wrapped]);
    attempt(port1, "untouched tls socket twice", [wrapped, wrapped]);
    wrapped.destroy();
    client.destroy();
    server.close(() => port1.close());
  });
});
