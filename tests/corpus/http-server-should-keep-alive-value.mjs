// res.shouldKeepAlive stores an assignment as-is: a falsy non-boolean keeps
// its own value on the read (0 reads back as the number 0, "x" as a string),
// and the head writer reads its truthiness — 0 sends "Connection: close" and
// the socket closes after the response, as a boolean false would.
//
// A JavaScript program can write those values; the property is Node's plain
// data property, not a coerced boolean.
import * as http from "node:http";

const server = http.createServer((req, res) => {
  res.shouldKeepAlive = 0;
  console.log("zero", res.shouldKeepAlive, typeof res.shouldKeepAlive);
  res.shouldKeepAlive = "x";
  console.log("text", res.shouldKeepAlive, typeof res.shouldKeepAlive);
  res.shouldKeepAlive = 0;
  res.end("ok");
});

server.listen(0, () => {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const req = http.get({ host: "127.0.0.1", port: server.address().port, agent }, (res) => {
    res.resume();
    const conn = String(res.headers.connection ?? "none");
    const sock = req.socket;
    let closed = false;
    sock.on("close", () => (closed = true));
    res.on("end", () => {
      setTimeout(() => {
        console.log("connection=" + conn + " closed=" + closed);
        agent.destroy();
        server.close(() => console.log("done"));
      }, 200);
    });
  });
  req.on("error", () => {});
});
