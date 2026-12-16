import * as http from "node:http";
import * as net from "node:net";
import { rmSync } from "node:fs";

const base = process.env.TMPDIR ?? "/tmp";

const socketPath = (label: string): string => {
  const path = `${base}/scriptc-listen-backlog-${label}-${process.pid}.sock`;
  try {
    rmSync(path);
  } catch {}
  return path;
};

const echo = (peer: net.Socket): void => {
  peer.on("error", () => {});
  peer.end("bye");
};

const report = (label: string, server: net.Server, backlog: number): void => {
  const bound = server.address() as net.AddressInfo;
  console.log(
    label,
    backlog,
    bound.family,
    bound.address,
    bound.port > 0,
    server.listening,
  );
};

const portBacklog = (next: () => void): void => {
  const server = net.createServer(echo);
  server.listen(0, 511, () => {
    const bound = server.address() as net.AddressInfo;
    report("port-backlog", server, 511);
    const client = net.connect(bound.port, "127.0.0.1");
    client.setEncoding("utf8");
    client.on("data", (chunk: string) => console.log("port-backlog", "data", chunk.trim()));
    client.on("close", () => server.close(() => next()));
  });
};

const hostBacklog = (next: () => void): void => {
  const server = net.createServer(echo);
  server.listen(0, "127.0.0.1", 128, () => {
    const bound = server.address() as net.AddressInfo;
    report("host-backlog", server, 128);
    const client = net.connect(bound.port, "127.0.0.1");
    client.setEncoding("utf8");
    client.on("data", (chunk: string) => console.log("host-backlog", "data", chunk.trim()));
    client.on("close", () => server.close(() => next()));
  });
};

const hostBacklogListening = (next: () => void): void => {
  const server = net.createServer(echo);
  server.once("listening", () => {
    report("host-backlog-listening", server, 1);
    server.close(() => next());
  });
  server.listen(0, "127.0.0.1", 1);
};

const pathBacklog = (next: () => void): void => {
  const path = socketPath("path");
  const server = net.createServer(echo);
  server.listen(path, 511, () => {
    console.log("path-backlog", 511, server.listening);
    const client = net.connect(path);
    client.setEncoding("utf8");
    client.on("data", (chunk: string) => console.log("path-backlog", "data", chunk.trim()));
    client.on("close", () => server.close(() => next()));
  });
};

const pathBacklogListening = (next: () => void): void => {
  const path = socketPath("path-listening");
  const server = net.createServer(echo);
  server.once("listening", () => {
    console.log("path-backlog-listening", 5, server.listening);
    server.close(() => next());
  });
  server.listen(path, 5);
};

const httpBacklog = (next: () => void): void => {
  const server = http.createServer((request, response) => {
    console.log("http-backlog", request.url);
    response.end("home");
  });
  server.listen(0, "127.0.0.1", 511, () => {
    const bound = server.address() as net.AddressInfo;
    report("http-backlog", server, 511);
    const client = net.connect(bound.port, "127.0.0.1");
    client.setEncoding("utf8");
    client.write("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    client.on("data", (chunk: string) => {
      if (chunk.includes("home")) console.log("http-backlog", "body");
    });
    client.on("close", () => server.close(() => next()));
  });
};

const bagBacklog = (next: () => void): void => {
  const server = net.createServer(echo);
  server.listen({ port: 0, host: "127.0.0.1", backlog: 8 }, () => {
    const bound = server.address() as net.AddressInfo;
    report("bag-backlog", server, 8);
    const client = net.connect(bound.port, "127.0.0.1");
    client.setEncoding("utf8");
    client.on("data", (chunk: string) => console.log("bag-backlog", "data", chunk.trim()));
    client.on("close", () => server.close(() => next()));
  });
};

const steps: ((next: () => void) => void)[] = [
  portBacklog,
  hostBacklog,
  hostBacklogListening,
  pathBacklog,
  pathBacklogListening,
  httpBacklog,
  bagBacklog,
];

const run = (index: number): void => {
  if (index === steps.length) {
    console.log("done");
    return;
  }
  steps[index]!(() => run(index + 1));
};

run(0);
