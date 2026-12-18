// An object assigned to req.headers that points back at the request is a
// cycle through the message: the request is a collector node, so the pair is
// reclaimed when the exchange ends rather than held until exit (the
// sanitized lane's exit audit is the check).
import * as http from "node:http";
import type { AddressInfo } from "node:net";

const REQUESTS = 25;
const lines: string[] = [];
let seen = 0;

const server = http.createServer((req, res) => {
  const bag: any = { owner: req };
  req.headers = bag;
  seen++;
  res.end("ok");
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as AddressInfo).port;
const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

function one(): Promise<void> {
  return new Promise((resolve) => {
    const request = http.get({ host: "127.0.0.1", port, path: "/p", agent }, (response) => {
      response.resume();
      response.on("end", resolve);
    });
    request.on("error", () => resolve());
  });
}

for (let i = 0; i < REQUESTS; i++) await one();
agent.destroy();
await new Promise<void>((resolve) => server.close(() => resolve()));
lines.push(`requests ${seen === REQUESTS ? "all" : "some"}`);
lines.push("server closed");
for (const line of lines) console.log(line);
