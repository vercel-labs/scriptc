// The HTTP/1 server diagnostics channels. Node's _http_server publishes
// three process-global channels for every request that reaches
// parserOnIncoming:
//
//   http.server.response.created  { request, response }
//   http.server.request.start     { request, response, socket, server }
//   http.server.response.finish   { request, response, socket, server }
//
// response.created comes from the ServerResponse constructor and
// request.start just after it, both before the 'request' listeners;
// response.finish comes from the server's own 'finish' listener, ahead of any
// the program adds. A request the server answers itself (the 417 for an
// unrecognised Expect, here) still publishes all three and fires no
// 'request'.
//
// The program runs a keep-alive client against a server in the same process:
// a GET, a POST with a body, and a 417. Per URL it reports the channel
// sequence and each message's shape — key order, the request and response
// the program's own listener holds (compared by identity), the socket and
// server, the status, and whether the response had finished. The client's
// own result closes each block, so the blocks are comparable whatever order
// the two ends' events land in.
//
// The response's own socket view follows Node's assignSocket: it is null in
// the created and start messages (the response exists before the parser
// hands it the socket) and the message's socket at finish, since the server
// publishes that channel before detaching the socket. The program's own
// 'finish' listener, registered after the server's, runs after the detach
// and sees null.
import * as http from "node:http";
import * as dc from "node:diagnostics_channel";
import type { AddressInfo } from "node:net";

interface Seen {
  name: string;
  request: any;
  response: any;
  socket: any;
  server: any;
  keys: string[];
  status: number;
  finished: boolean;
  resSocket: string;
}

const seen: Seen[] = [];
const handlerReqs: { url: string; req: any; res: any }[] = [];
const handlerSockets: { url: string; socket: string }[] = [];
const clientLines: { url: string; text: string }[] = [];

const names = [
  "http.server.response.created",
  "http.server.request.start",
  "http.server.response.finish",
];
for (const name of names) {
  dc.subscribe(name, (msg: any) => {
    seen.push({
      name,
      request: msg.request,
      response: msg.response,
      socket: msg.socket,
      server: msg.server,
      keys: Object.keys(msg),
      status: msg.response.statusCode,
      finished: msg.response.writableFinished,
      resSocket:
        msg.response.socket === null
          ? "null"
          : msg.response.socket === msg.socket
            ? "same"
            : "other",
    });
  });
}

let server: http.Server;
const serverSockets: any[] = [];
server = http.createServer((req: http.IncomingMessage, res: http.ServerResponse) => {
  handlerReqs.push({ url: req.url ?? "", req, res });
  res.on("finish", () => {
    handlerSockets.push({ url: req.url ?? "", socket: res.socket === null ? "null" : "socket" });
  });
  if (req.url === "/post") {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (d: string) => (body += d));
    req.on("end", () => res.end(`got ${body}`));
    return;
  }
  res.setHeader("x-a", "1");
  res.end("ok");
});
server.on("connection", (socket) => serverSockets.push(socket));

function shortName(name: string): string {
  return name.slice(name.indexOf(".server.") + ".server.".length);
}

function flush(): void {
  for (const entry of handlerReqs) {
    const mine = seen.filter((s) => s.request === entry.req);
    const label = entry.url;
    console.log(`${label} sequence=${mine.map((s) => shortName(s.name)).join(",")}`);
    for (const s of mine) {
      const parts = [`${label} ${shortName(s.name)} keys=${s.keys.join(",")}`];
      parts.push(`request=${s.request === entry.req} response=${s.response === entry.res}`);
      const hasSocket = s.keys.indexOf("socket") >= 0;
      if (hasSocket) {
        parts.push(`server=${s.server === server}`);
        parts.push(`socket=${serverSockets.indexOf(s.socket) >= 0 ? "connection" : "other"}`);
      }
      parts.push(`status=${s.status} finished=${s.finished} resSocket=${s.resSocket}`);
      console.log(parts.join(" "));
    }
    const handlerSocket = handlerSockets.find((h) => h.url === label);
    if (handlerSocket) console.log(`${label} handler-finish socket=${handlerSocket.socket}`);
  }
  // the 417 request never reaches the handler: report it from its identifier
  for (const s of seen) {
    if (handlerReqs.some((e) => e.req === s.request)) continue;
    if (s.name !== "http.server.response.created") continue;
    const mine = seen.filter((m) => m.request === s.request);
    console.log(`${s.request.url} sequence=${mine.map((m) => shortName(m.name)).join(",")}`);
    for (const m of mine) {
      console.log(
        `${s.request.url} ${shortName(m.name)} keys=${m.keys.join(",")} status=${m.status} finished=${m.finished} resSocket=${m.resSocket}`,
      );
    }
  }
  for (const c of clientLines) console.log(c.text);
  seen.length = 0;
}

function get(path: string, options: http.RequestOptions, body?: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const req = http.request(options, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d: string) => (text += d));
      res.on("end", () => {
        clientLines.push({ url: path, text: `client ${path} ${res.statusCode} ${text}` });
        resolve();
      });
    });
    if (body !== undefined) req.end(body);
    else req.end();
  });
}

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const base: http.RequestOptions = { host: "127.0.0.1", port, agent };
  get("/one", { ...base, path: "/one" })
    .then(() => get("/post", { ...base, path: "/post", method: "POST" }, "abc"))
    .then(() => get("/expect", { ...base, path: "/expect", headers: { Expect: "nonsense" } }))
    .then(() => {
      agent.destroy();
      server.close(() => {
        flush();
        console.log("done");
      });
    });
});
