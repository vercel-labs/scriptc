// A net or http Server passed through an untyped value dispatches listen through the dynamic handle ladder: options bags with port, host, backlog, exclusive, path and signal bind, register the callback once, and answer the documented errors.
import * as net from "node:net";
import * as http from "node:http";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function listenWith(server, options, cb) {
  return server.listen(options, cb);
}

function listenThree(server, first, second, cb) {
  return server.listen(first, second, cb);
}

const show = (label, fn) => {
  try {
    const value = fn();
    console.log(label, "ok", typeof value);
  } catch (e) {
    console.log(label, "throws", e.name, e.code, JSON.stringify(e.message));
  }
};

const main = async () => {
  await new Promise((resolve) => {
    const server = net.createServer();
    let calls = 0;
    server.on("error", (e) => {
      console.log("net error", e.code);
      resolve();
    });
    const returned = listenWith(server, { port: 0, host: "127.0.0.1" }, () => {
      calls++;
      const info = server.address();
      console.log("net options", returned === server, server.listening, info.family, info.address, info.port > 0);
      setTimeout(() => {
        console.log("net callback calls", calls);
        server.close(() => resolve());
      }, 10);
    });
  });
  await new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.end("ok:" + req.url);
    });
    server.on("error", (e) => {
      console.log("http error", e.code);
      resolve();
    });
    const returned = listenWith(server, { port: 0, host: "127.0.0.1", backlog: 8 }, () => {
      const info = server.address();
      console.log("http options", returned === server, server.listening, info.address, info.port > 0);
      http
        .get({ host: info.address, port: info.port, path: "/hi" }, (res) => {
          let body = "";
          res.on("data", (chunk) => (body += chunk));
          res.on("end", () => {
            console.log("http response", res.statusCode, body);
            server.close(() => resolve());
          });
        })
        .on("error", (e) => {
          console.log("http client error", e.code);
          server.close(() => resolve());
        });
    });
  });
  await new Promise((resolve) => {
    const server = net.createServer();
    let events = 0;
    server.on("listening", () => {
      events++;
      const info = server.address();
      console.log("event only", server.listening, info.address, info.port > 0);
      setTimeout(() => {
        console.log("event count", events);
        server.close(() => resolve());
      }, 10);
    });
    const returned = listenWith(server, { port: 0, host: "127.0.0.1" }, undefined);
    console.log("event call returned", returned === server);
  });
  await new Promise((resolve) => {
    const server = net.createServer();
    listenWith(server, { port: "0", host: "127.0.0.1", exclusive: true }, () => {
      const info = server.address();
      console.log("string port exclusive", server.listening, info.address, info.port > 0);
      server.close(() => resolve());
    });
  });
  await new Promise((resolve) => {
    const controller = new AbortController();
    const server = net.createServer();
    server.on("close", () => {
      console.log("signal close", server.listening);
      resolve();
    });
    listenWith(server, { port: 0, host: "127.0.0.1", signal: controller.signal }, () => {
      console.log("signal listening", server.listening);
      controller.abort();
    });
  });
  show("empty options", () => {
    const server = net.createServer();
    server.on("error", () => {});
    return listenWith(server, {}, undefined);
  });
  show("bad port", () => {
    const server = net.createServer();
    return listenWith(server, { port: -1 }, undefined);
  });
  show("bad host", () => {
    const server = net.createServer();
    return listenWith(server, { port: 0, host: 5 }, undefined);
  });
  await new Promise((resolve) => {
    const dir = mkdtempSync(join(tmpdir(), "dynlisten-"));
    const socketPath = join(dir, "s.sock");
    const server = net.createServer();
    server.on("error", (e) => {
      console.log("path error", e.code);
      rmSync(dir, { recursive: true, force: true });
      resolve();
    });
    listenWith(server, { path: socketPath }, () => {
      console.log("path listening", server.listening, existsSync(socketPath));
      server.close(() => {
        rmSync(dir, { recursive: true, force: true });
        resolve();
      });
    });
  });
  await new Promise((resolve) => {
    const server = net.createServer();
    listenThree(server, 0, "127.0.0.1", () => {
      const info = server.address();
      console.log("positional", server.listening, info.address, info.port > 0);
      server.close(() => resolve());
    });
  });
  await new Promise((resolve) => {
    const server = net.createServer();
    server.on("listening", () => { console.log("trailing undefined listening"); server.close(() => resolve()); });
    listenThree(server, 0, () => console.log("trailing undefined callback"), undefined);
  });
  await new Promise((resolve) => {
    const server = net.createServer();
    server.on("listening", () => { console.log("direct trailing undefined listening"); server.close(() => resolve()); });
    server.listen(0, () => console.log("direct trailing undefined callback"), undefined);
  });
  await new Promise((resolve) => {
    const server = net.createServer();
    let fired = "";
    server.on("listening", () => { fired = "listening"; });
    server.on("error", () => { fired = "error"; });
    try { listenWith(server, { port: 0, backlog: { valueOf() { throw new Error("boom"); } } }, () => { fired = "callback"; }); }
    catch (e) { console.log("backlog caught", e.name, e.message); }
    setTimeout(() => { console.log("backlog fired", JSON.stringify(fired)); resolve(); }, 20);
  });
  await new Promise((resolve) => {
    const server = net.createServer();
    let fired = "";
    server.on("listening", () => { fired = "listening"; });
    const arg = { valueOf() { throw new Error("arg boom"); } };
    try { listenThree(server, 0, arg, undefined); }
    catch (e) { console.log("backlog arg caught", e.name, e.message); }
    setTimeout(() => { console.log("backlog arg fired", JSON.stringify(fired)); resolve(); }, 20);
  });
  await new Promise((resolve) => {
    const server = net.createServer();
    const options = Object.assign(Object.create({ host: "127.0.0.1" }), { port: 0 });
    listenWith(server, options, () => { const info = server.address(); console.log("inherited host", info.family, info.address, info.port > 0); server.close(() => resolve()); });
  });
  await new Promise((resolve) => {
    const server = net.createServer();
    const options = { port: 0, get host() { return "127.0.0.1"; } };
    listenWith(server, options, () => { const info = server.address(); console.log("getter host", info.family, info.address, info.port > 0); server.close(() => resolve()); });
  });
  console.log("done");
};
main();
