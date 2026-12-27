import * as http from "node:http";
import * as net from "node:net";

type BodyCase = { path: string; enc: string; parts: string[]; mode: "data" | "iterate" | "pipe" | "switch" };

const bodies: BodyCase[] = [
  { path: "latin1", enc: "latin1", parts: ["c3", "a9ff"], mode: "data" },
  { path: "binary", enc: "binary", parts: ["e9"], mode: "data" },
  { path: "ascii", enc: "ascii", parts: ["ff7f41"], mode: "data" },
  { path: "hex", enc: "hex", parts: ["4142", "43"], mode: "data" },
  { path: "base64", enc: "base64", parts: ["41", "4243", "44"], mode: "data" },
  { path: "base64url", enc: "base64url", parts: ["fbff41"], mode: "data" },
  { path: "utf16le", enc: "utf16le", parts: ["41", "0042", "43"], mode: "data" },
  { path: "ucs2", enc: "ucs2", parts: ["4100420043"], mode: "data" },
  { path: "utf8-split", enc: "utf8", parts: ["e2", "82ac", "41"], mode: "data" },
  { path: "utf8-tail", enc: "utf8", parts: ["41e282"], mode: "data" },
  { path: "upper", enc: "UTF-8", parts: ["41"], mode: "data" },
  { path: "empty", enc: "", parts: ["41"], mode: "data" },
  { path: "iterate", enc: "latin1", parts: ["c3a9"], mode: "iterate" },
  { path: "switch", enc: "hex", parts: ["41", "e9"], mode: "switch" },
  { path: "pipe", enc: "latin1", parts: ["c3a9"], mode: "pipe" },
];

const server = http.createServer((req, res) => {
  const name = (req.url ?? "").slice(1);
  if (name === "unknown") {
    try {
      req.setEncoding("utf16be");
    } catch (error) {
      const failure = error as NodeJS.ErrnoException;
      console.log("unknown", failure.name, failure.code, failure.message);
    }
    req.resume();
    res.end("ok");
    return;
  }
  const body = bodies.find((candidate) => candidate.path === name)!;
  req.setEncoding(body.enc);
  if (body.mode === "iterate") {
    void (async () => {
      const chunks: string[] = [];
      for await (const chunk of req) chunks.push(String(chunk));
      console.log(name, chunks.map((chunk) => typeof chunk).join(","), chunks.join("|"));
      res.end("ok");
    })();
    return;
  }
  if (body.mode === "switch") {
    void (async () => {
      const chunks: string[] = [];
      for await (const chunk of req) {
        chunks.push(String(chunk));
        if (chunks.length === 1) req.setEncoding("latin1");
      }
      console.log(name, chunks.map((chunk) => typeof chunk).join(","), chunks.join("|"));
      res.end("ok");
    })();
    return;
  }
  if (body.mode === "pipe") {
    req.pipe(res);
    return;
  }
  const chunks: string[] = [];
  req.on("data", (chunk) => {
    chunks.push(String(chunk));
  });
  req.on("end", () => {
    console.log(name, typeof chunks[0], chunks.join("|"));
    res.end("ok");
  });
});

const upstream = http.createServer((req, res) => {
  req.resume();
  if (req.url === "/tail") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(Buffer.from("41e282", "hex"));
    return;
  }
  res.writeHead(200, { "content-type": "text/plain" });
  res.end(Buffer.from("c3a9ff", "hex"));
});

function request(port: number, item: BodyCase, done: () => void): void {
  const socket = net.connect(port, "127.0.0.1", () => {
    const body = Buffer.concat(item.parts.map((part) => Buffer.from(part, "hex")));
    socket.write(
      `POST /${item.path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: ${body.length}\r\n\r\n`,
    );
    let part = 0;
    const pump = (): void => {
      if (part >= item.parts.length) {
        socket.end();
        return;
      }
      socket.write(Buffer.from(item.parts[part++]!, "hex"));
      setTimeout(pump, 30);
    };
    pump();
  });
  let response = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    response += chunk;
  });
  socket.on("close", () => {
    if (item.mode === "pipe") console.log(item.path, JSON.stringify(response.split("\r\n\r\n")[1] ?? ""));
    done();
  });
}

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as net.AddressInfo).port;
  const queue: BodyCase[] = [...bodies, { path: "unknown", enc: "", parts: ["41"], mode: "data" }];
  const next = (): void => {
    const item = queue.shift();
    if (item === undefined) {
      upstream.listen(0, "127.0.0.1", () => {
        const up = (upstream.address() as net.AddressInfo).port;
        http.get({ host: "127.0.0.1", port: up, path: "/" }, (res) => {
          res.setEncoding("latin1");
          const chunks: string[] = [];
          res.on("data", (chunk) => {
            chunks.push(String(chunk));
          });
          res.on("end", () => {
            console.log("client latin1", typeof chunks[0], chunks.join("|"));
            http.get({ host: "127.0.0.1", port: up, path: "/tail" }, (tail) => {
              tail.setEncoding("utf8");
              const pieces: string[] = [];
              tail.on("data", (chunk) => {
                pieces.push(String(chunk));
              });
              tail.on("end", () => {
                console.log("client utf8", pieces.join("|"));
                upstream.close();
                server.close();
              });
            });
          });
        });
      });
      return;
    }
    request(port, item, next);
  };
  next();
});
