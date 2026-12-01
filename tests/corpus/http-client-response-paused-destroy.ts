// Destroying a response whose body is held (paused) closes it at once:
// Node reports 'aborted' and then 'close', with destroyed true and no 'end'.
// The exchange must be released through the response's own chain — a pooled
// keep-alive socket no longer names the client — so repeated cycles do not
// retain completed exchanges.
import * as http from "node:http";
const server = http.createServer((req, res) => res.end("hello"));
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const req = http.request({ host: "127.0.0.1", port, path: "/", agent }, (res) => {
    const seq: string[] = [];
    res.on("end", () => seq.push("end"));
    res.on("aborted", () => seq.push("aborted"));
    res.on("error", (e: Error) => seq.push("error:" + String((e as { code?: string }).code ?? e.message)));
    res.on("close", () => {
      seq.push("close");
      setTimeout(() => {
        console.log("response", seq.join(","), "destroyed", String(res.destroyed));
        agent.destroy();
        server.close();
      }, 50);
    });
    res.pause();
    res.destroy();
  });
  req.on("error", (e: Error) => console.log("req error", e.message));
  req.end();
});
