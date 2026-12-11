// A completed keep-alive client response that nobody reads must not pin the
// exchange. Each probe receives a small complete body over a keep-alive
// connection and drops the response unread (no data listener, no resume, no
// destroy); the socket then goes back to its agent's pool. A response nobody
// drains must leave no client, request or response behind. A kept response is
// read normally afterwards: its body arrives and it closes after 'end', as in
// Node.
//
// Node keeps an unread response's socket attached until the response is read,
// so each probe uses its own keep-alive agent (torn down once the body has
// arrived) instead of reusing one connection: the runtime under test pools
// the socket as soon as the body is complete, which is the path covered here.
import * as http from "node:http";
import type { AddressInfo } from "node:net";

const BODY = "hello";
// macOS has 16,384 ephemeral ports (49152-65535) and a closed loopback
// connection keeps its client port in TIME_WAIT, so a lane that also runs
// other network programs can exhaust them; Node's oracle fails there too.
// 2,000 probes keep the repeated drop path well covered with headroom.
const PROBES = 2_000;

const server = http.createServer((_request, response) => {
  response.writeHead(200, { "content-length": String(BODY.length) });
  response.end(BODY);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address() as AddressInfo;

function nextTurn(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

let completed = 0;
let errored = 0;

async function dropUnread(): Promise<void> {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const response = await new Promise<http.IncomingMessage | null>((resolve) => {
    const request = http.request({ host: "127.0.0.1", port, path: "/", agent }, (incoming) =>
      resolve(incoming),
    );
    request.on("error", () => resolve(null));
    request.end();
  });
  if (response === null) {
    errored++;
    agent.destroy();
    return;
  }
  // Wait for the whole body to arrive, then drop the response unread.
  for (let spins = 0; spins < 1000 && !response.complete; spins++) await nextTurn();
  if (response.complete) completed++;
  // The response's socket is pooled here; tearing the agent down keeps one
  // probe to one socket (Node holds an unread response's socket until read).
  agent.destroy();
}

for (let i = 0; i < PROBES; i++) await dropUnread();

// A kept response stays readable: the body arrives, then 'close' follows
// 'end', with the request's 'close' between them, as in Node.
const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
const order: string[] = [];
const parts: string[] = [];
const response = await new Promise<http.IncomingMessage>((resolve) => {
  const request = http.request({ host: "127.0.0.1", port, path: "/", agent }, (incoming) =>
    resolve(incoming),
  );
  request.on("close", () => order.push("request:close"));
  request.end();
});
response.on("end", () => order.push("end"));
response.on("close", () => order.push("close"));
response.on("data", (chunk: Buffer) => parts.push(String(chunk)));
await new Promise<void>((resolve) => response.on("close", () => resolve()));

console.log("probes completed", completed, "errored", errored);
console.log(
  `kept ${JSON.stringify(parts.join(""))} ${order.join(",")} destroyed ${String(response.destroyed)}`,
);

agent.destroy();
await new Promise<void>((resolve) => server.close(() => resolve()));
