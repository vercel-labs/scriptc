// res.shouldKeepAlive decides whether the connection persists after the
// response. Node starts it at the request's verdict (true for an HTTP/1.1
// request without Connection: close, false for one that asks to close or
// for HTTP/1.0), stores an assignment as-is, and reads the property when the
// head is written: false sends "Connection: close" and closes the socket
// after the response, true sends "Connection: keep-alive". An assignment
// after the head is out changes neither the header nor the close (the read
// answers the assigned value), and a non-close Connection header the program
// set itself keeps the connection alive.
//
// Each case runs its own server against one client and prints what the
// server read (in the handler and in the finish listener), the response's
// Connection header, and whether the client's socket closed once the
// response ended.
import * as http from "node:http";
import * as net from "node:net";
import type { AddressInfo } from "node:net";

interface Case {
  name: string;
  handler: (res: http.ServerResponse) => void;
}

function keepAliveCase(c: Case): Promise<void> {
  return new Promise<void>((resolve) => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      seen.push(`default=${String(res.shouldKeepAlive)}`);
      res.on("finish", () => seen.push(`after=${String(res.shouldKeepAlive)}`));
      c.handler(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
      const onResponse = (res: http.IncomingMessage): void => {
        res.resume();
        const conn = String(res.headers.connection ?? "none");
        const sock = req.socket;
        let closed = false;
        sock.on("close", () => (closed = true));
        res.on("end", () => {
          setTimeout(() => {
            console.log(`${c.name} connection=${conn} closed=${closed} ${seen.join(" ")}`);
            agent.destroy();
            server.close(() => resolve());
          }, 200);
        });
      };
      const req = http.request({ host: "127.0.0.1", port, agent }, onResponse);
      req.on("error", () => {});
      req.end();
    });
  });
}

// HTTP/1.0 has no keep-alive by default: the response says close and the
// server shuts the socket after it.
function http10Case(): Promise<void> {
  return new Promise<void>((resolve) => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      seen.push(`default=${String(res.shouldKeepAlive)}`);
      res.end("x");
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      const sock = net.connect(port, "127.0.0.1", () => sock.write("GET / HTTP/1.0\r\nHost: x\r\n\r\n"));
      let raw = "";
      sock.on("data", (d) => (raw += d.toString("utf8")));
      sock.on("close", () => {
        const lines = raw.split("\r\n");
        const connection = lines.filter((l) => l.toLowerCase().startsWith("connection:"));
        const value = connection.length > 0 ? connection[0].split(":")[1].trim() : "none";
        console.log(`http10 connection=${value} closed=true ${seen.join(" ")}`);
        server.close(() => resolve());
      });
    });
  });
}

const cases: Case[] = [
  { name: "default", handler: (res) => res.end("x") },
  {
    name: "set-false",
    handler: (res) => {
      res.shouldKeepAlive = false;
      res.end("x");
    },
  },
  {
    name: "set-true",
    handler: (res) => {
      res.shouldKeepAlive = true;
      res.end("x");
    },
  },
  {
    name: "after-head",
    handler: (res) => {
      res.writeHead(200);
      res.shouldKeepAlive = false;
      res.end("x");
    },
  },
  {
    name: "false-then-true",
    handler: (res) => {
      res.shouldKeepAlive = false;
      res.shouldKeepAlive = true;
      res.end("x");
    },
  },
  {
    name: "own-keep-alive-header",
    handler: (res) => {
      res.shouldKeepAlive = false;
      res.setHeader("Connection", "keep-alive");
      res.end("x");
    },
  },
];

(async () => {
  for (const c of cases) await keepAliveCase(c);
  await http10Case();
  console.log("done");
})();
