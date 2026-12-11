// A 'data' listener that reads the request captures it, which is a cycle
// from the message through its listener closure: the request is a collector
// node, so the cycle is reclaimed when the exchange ends (the sanitized
// lane's exit audit is the check).
import * as http from "node:http";
import type { AddressInfo } from "node:net";

const REQUESTS = 25;
const lines: string[] = [];
let seen = 0;

const server = http.createServer((req, res) => {
  let bytes = 0;
  req.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    if (req.url === "/never") bytes += 1; // the capture: the closure reads req
  });
  req.on("end", () => {
    seen++;
    res.end(`bytes ${bytes}`);
  });
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as AddressInfo).port;
const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

function one(): Promise<string> {
  return new Promise((resolve) => {
    const request = http.request(
      { host: "127.0.0.1", port, path: "/p", method: "POST", agent },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () => resolve(body));
      },
    );
    request.on("error", () => resolve("error"));
    request.end("abc");
  });
}

let bodies = 0;
for (let i = 0; i < REQUESTS; i++) {
  if ((await one()) === "bytes 3") bodies++;
}
agent.destroy();
await new Promise<void>((resolve) => server.close(() => resolve()));
lines.push(`requests ${seen === REQUESTS ? "all" : "some"}`);
lines.push(`bodies ${bodies === REQUESTS ? "all" : "some"}`);
for (const line of lines) console.log(line);
