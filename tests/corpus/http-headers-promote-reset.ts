// Promoting req.headers to the assigned object with a per-name write and
// resetting it with a null assignment, over and over on one request: the
// promotion retains the parsed view for the override slot while the cached
// view keeps its own reference, so every reset must drop BOTH references.
// A reset that drops only one leaks the promoted object (and the request it
// points back at) on every round, which a client-driven loop turns into
// unbounded memory. The sanitized lane's exit audit and LeakSanitizer check
// the leak directly; the harness's memory row checks the resident set stays
// flat over 100,000 rounds.
//
// SCRIPTC_HEADERS_ROUNDS changes the round count and SCRIPTC_HEADERS_RSS=1
// adds the process's peak resident set to stdout. The differential corpus
// leaves both unset, so Node and the native binary print the same lines.
import * as http from "node:http";
import type { AddressInfo } from "node:net";

const rounds = Number(process.env.SCRIPTC_HEADERS_ROUNDS ?? 100_000);
const measureRss = process.env.SCRIPTC_HEADERS_RSS === "1";
// Each promoted object carries a fresh ~1 KiB string, so a leaked reference
// per reset shows up as real growth rather than allocator noise.
const payload = "header".repeat(170);

let seen = 0;
const server = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    for (let i = 0; i < rounds; i++) {
      req.headers["owner"] = req as any;
      req.headers["payload"] = payload + i;
      req.headers = null as any;
    }
    seen++;
    res.end("ok");
  });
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

await one();
agent.destroy();
await new Promise<void>((resolve) => server.close(() => resolve()));
console.log(`rounds ${rounds}`);
console.log(`requests ${seen === 1 ? "all" : "some"}`);
if (measureRss) console.log("maxrss", Math.round(process.resourceUsage().maxRSS));
