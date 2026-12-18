// Resetting req.headers repeatedly after a per-name write: the write promotes
// the parsed view to be the assigned object, so the override and the cached
// view sit in both slots, and the object holds the request. Every reset drops
// those aliased references; the runtime unlinks before it releases, and an
// aliased object is released once. The sanitized lane's exit audit and ASan
// are the check: no immortal objects left and the graph reclaimed per request.
import * as http from "node:http";

const ROUNDS = 200;
const REQUESTS = 20;
const lines = [];

const server = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    for (let i = 0; i < ROUNDS; i++) {
      req.headers.owner = req;
      req.headers = null;
    }
    lines.push(`${req.url} rounds ${ROUNDS}`);
    res.end("ok");
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

function one(path) {
  return new Promise((resolve) => {
    const request = http.get({ host: "127.0.0.1", port, path, agent }, (response) => {
      response.resume();
      response.on("end", resolve);
    });
    request.on("error", () => resolve());
  });
}

for (let i = 0; i < REQUESTS; i++) await one(`/p${i}`);
agent.destroy();
await new Promise((resolve) => server.close(() => resolve()));
lines.push("done");
for (const line of lines.slice(0, 1).concat(lines.slice(-1))) console.log(line);
