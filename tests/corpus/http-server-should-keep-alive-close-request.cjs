// The head-time verdicts Node's writeHead/_storeHeader rewrite on the
// property itself, and the connection a handler's own override decides:
// a 204/304 with a chunked encoding forces shouldKeepAlive false, a final
// response to an unanswered Expect: 100-continue does the same, and a
// handler that sets shouldKeepAlive = true on a request whose own
// Connection: close asked for the opposite keeps the socket open.
//
// The last case sends a second request on that kept-open socket: the
// request's Connection: close closed the parser, so Node answers the fixed
// 400 and destroys the socket instead of serving the second request.
//
// Each case runs its own server against one raw client and prints what the
// handler read, the response's Connection header, and whether the client's
// socket closed once the response ended.
const http = require("node:http");
const net = require("node:net");

function runCase(c) {
  return new Promise((resolve) => {
    const seen = [];
    const server = http.createServer();
    const respond = (res) => {
      seen.push(`default=${String(res.shouldKeepAlive)}`);
      res.on("finish", () => seen.push(`after=${String(res.shouldKeepAlive)}`));
      c.handle(res);
    };
    if (c.checkContinue) server.on("checkContinue", (req, res) => respond(res));
    else server.on("request", (req, res) => respond(res));
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      const sock = net.connect(port, "127.0.0.1", () => sock.write(c.request));
      let raw = "";
      let closed = false;
      let scheduled = false;
      sock.on("close", () => (closed = true));
      sock.on("data", (chunk) => {
        raw += chunk.toString("utf8");
        if (scheduled) return;
        scheduled = true;
        setTimeout(() => {
          const lines = raw
            .split("\r\n")
            .filter((line) => line.toLowerCase().startsWith("connection:"));
          const connection = lines.length > 0 ? lines[0].split(":")[1].trim() : "none";
          console.log(`${c.name} connection=${connection} closed=${closed} ${seen.join(" ")}`);
          sock.destroy();
          server.close(() => resolve());
        }, 200);
      });
    });
  });
}

// After the first response kept the socket open, a second request is
// rejected by the parser (Node's HPE_CLOSED_CONNECTION): the fixed 400 goes
// out and the socket closes.
function secondRequestCase() {
  return new Promise((resolve) => {
    const seen = [];
    const server = http.createServer((req, res) => {
      seen.push(`default=${String(res.shouldKeepAlive)}`);
      res.on("finish", () => seen.push(`after=${String(res.shouldKeepAlive)}`));
      if (req.url === "/first") res.shouldKeepAlive = true;
      res.end("x");
    });
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      const sock = net.connect(port, "127.0.0.1", () => {
        sock.write("GET /first HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
      });
      let first = "";
      let second = "";
      let sentSecond = false;
      let closed = false;
      sock.on("close", () => (closed = true));
      sock.on("data", (chunk) => {
        if (!sentSecond) {
          first += chunk.toString("utf8");
          if (!first.includes("\r\n\r\nx")) return;
          sentSecond = true;
          setTimeout(() => sock.write("GET /second HTTP/1.1\r\nHost: x\r\n\r\n"), 100);
        } else {
          second += chunk.toString("utf8");
        }
      });
      setTimeout(() => {
        const lines = first
          .split("\r\n")
          .filter((line) => line.toLowerCase().startsWith("connection:"));
        const connection = lines.length > 0 ? lines[0].split(":")[1].trim() : "none";
        const match = /^HTTP\/1\.1 (\d{3})/.exec(second);
        const status = match ? match[1] : "none";
        console.log(
          `close-request-second connection=${connection} second=${status} closed=${closed} ${seen.join(" ")}`,
        );
        sock.destroy();
        server.close(() => resolve());
      }, 500);
    });
  });
}

// A registered 'clientError' listener takes the parser error instead of the
// default 400: Node reports HPE_CLOSED_CONNECTION with the "Parse Error: "
// prefixed message, and the listener owns the socket.
function clientErrorMessageCase() {
  return new Promise((resolve) => {
    const errors = [];
    const server = http.createServer((req, res) => {
      if (req.url === "/first") res.shouldKeepAlive = true;
      res.end("x");
    });
    server.on("clientError", (err, socket) => {
      errors.push(`${err.code} ${JSON.stringify(err.message)}`);
      socket.destroy();
    });
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      const sock = net.connect(port, "127.0.0.1", () => {
        sock.write("GET /first HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
      });
      let first = "";
      let sentSecond = false;
      let closed = false;
      sock.on("close", () => (closed = true));
      sock.on("data", (chunk) => {
        if (sentSecond) return;
        first += chunk.toString("utf8");
        if (!first.includes("\r\n\r\nx")) return;
        sentSecond = true;
        setTimeout(() => sock.write("GET /second HTTP/1.1\r\nHost: x\r\n\r\n"), 100);
      });
      setTimeout(() => {
        console.log(`close-request-client-error ${errors.join(",")} closed=${closed}`);
        sock.destroy();
        server.close(() => resolve());
      }, 500);
    });
  });
}

(async () => {
  await runCase({
    name: "chunked-204",
    request: "GET / HTTP/1.1\r\nHost: x\r\n\r\n",
    handle: (res) => {
      res.statusCode = 204;
      res.setHeader("Transfer-Encoding", "chunked");
      res.end();
    },
  });
  await runCase({
    name: "expect-continue",
    checkContinue: true,
    request: "POST / HTTP/1.1\r\nHost: x\r\nExpect: 100-continue\r\nContent-Length: 1\r\n\r\n",
    handle: (res) => res.end("x"),
  });
  await runCase({
    name: "close-request-override",
    request: "GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
    handle: (res) => {
      res.shouldKeepAlive = true;
      res.end("x");
    },
  });
  await secondRequestCase();
  await clientErrorMessageCase();
  console.log("done");
})();
