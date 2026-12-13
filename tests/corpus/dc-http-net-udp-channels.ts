import * as http from "node:http";
import * as net from "node:net";
import * as dgram from "node:dgram";
import * as tls from "node:tls";
import { readFileSync } from "node:fs";
import * as os from "node:os";
import * as dc from "node:diagnostics_channel";
import type { AddressInfo } from "node:net";

const log: string[] = [];
const note = (line: string): void => {
  log.push(line);
};

let createdReq: any = null;
let startReq: any = null;
let finishReq: any = null;
let finishRes: any = null;
let errorReq: any = null;
let errorObj: any = null;
let clientSocket: any = null;
let serverSocket: any = null;
let listenOptions: any = null;
let listenErr: any = null;
let listenStarted = 0;
let listenEnded = 0;
let udpSockets = 0;
let udpSocket: any = null;

dc.subscribe("http.client.request.created", (msg: any) => {
  createdReq = msg.request;
  note(`created ${Object.keys(msg).join(",")}`);
});
dc.subscribe("http.client.request.start", (msg: any) => {
  startReq = msg.request;
  note(`start ${Object.keys(msg).join(",")} sameRequest=${msg.request === createdReq}`);
});
dc.subscribe("http.client.request.error", (msg: any) => {
  errorReq = msg.request;
  errorObj = msg.error;
  note(`request.error ${Object.keys(msg).join(",")} code=${msg.error.code}`);
});
dc.subscribe("http.client.response.finish", (msg: any) => {
  finishReq = msg.request;
  finishRes = msg.response;
  note(
    `response.finish ${Object.keys(msg).join(",")} sameRequest=${msg.request === createdReq} status=${msg.response.statusCode}`,
  );
});
dc.subscribe("net.client.socket", (msg: any) => {
  clientSocket = msg.socket;
  note(`client.socket ${Object.keys(msg).join(",")}`);
});
const onServerSocket = (msg: any): void => {
  serverSocket = msg.socket;
  note(`server.socket ${Object.keys(msg).join(",")}`);
};
dc.subscribe("net.server.socket", onServerSocket);
dc.subscribe("tracing:net.server.listen:asyncStart", (msg: any) => {
  listenOptions = msg.options;
  listenStarted++;
  note(`listen.start ${Object.keys(msg).join(",")} options=${Object.keys(msg.options).join(",")}`);
});
dc.subscribe("tracing:net.server.listen:asyncEnd", (msg: any) => {
  listenEnded++;
  note(`listen.end ${Object.keys(msg).join(",")}`);
});
dc.subscribe("tracing:net.server.listen:error", (msg: any) => {
  listenErr = msg.error;
  note(`listen.error ${Object.keys(msg).join(",")} code=${msg.error.code}`);
});
const onUdpSocket = (msg: any): void => {
  udpSockets++;
  udpSocket = msg.socket;
  note(`udp.socket ${Object.keys(msg).join(",")}`);
};
dc.subscribe("udp.socket", onUdpSocket);

function bodyServer(): net.Server {
  return net.createServer((socket: net.Socket) => {
    let seen = "";
    socket.on("data", (chunk: Buffer) => {
      seen += chunk.toString();
      if (seen.includes("0\r\n\r\n")) {
        socket.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
      }
    });
  });
}

function rawServer(connection: string): net.Server {
  return net.createServer((socket: net.Socket) => {
    socket.on("data", () => {
      socket.write(`HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: ${connection}\r\n\r\nok`);
    });
  });
}

function get(port: number, agent: any): Promise<string> {
  return new Promise<string>((resolve) => {
    const req = http.request(
      { port, host: "127.0.0.1", agent, method: "GET", path: "/" },
      (res: http.IncomingMessage) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => {
          const same =
            createdReq === req && startReq === req && finishReq === req && finishRes === res;
          resolve(`${res.statusCode} ${body} sameObjects=${same}`);
        });
      },
    );
    req.on("error", (e: Error) => resolve(`error ${e.message}`));
    req.end();
  });
}

note("== fresh socket");
const once = rawServer("close");
await new Promise<void>((resolve) => once.listen(0, "127.0.0.1", resolve));
const first = await get((once.address() as AddressInfo).port, false);
note(
  `done ${first} clientSocketPublished=${clientSocket !== null} serverSocketPublished=${serverSocket !== null}`,
);
await new Promise<void>((resolve) => once.close(() => resolve()));

note("== reused socket");
const keep = rawServer("keep-alive");
await new Promise<void>((resolve) => keep.listen(0, "127.0.0.1", resolve));
const keepPort = (keep.address() as AddressInfo).port;
const agent = new http.Agent({ keepAlive: true });
clientSocket = null;
serverSocket = null;
const second = await get(keepPort, agent);
note(`published for the first connection: ${clientSocket !== null} / ${serverSocket !== null}`);
clientSocket = null;
serverSocket = null;
const third = await get(keepPort, agent);
note(`published for the reused connection: ${clientSocket !== null} / ${serverSocket !== null}`);
note(`done ${second} / ${third}`);
agent.destroy();
await new Promise<void>((resolve) => keep.close(() => resolve()));

note("== body ordering");
const collect = bodyServer();
await new Promise<void>((resolve) => collect.listen(0, "127.0.0.1", resolve));
await new Promise<void>((resolve) => {
  const req = http.request(
    { port: (collect.address() as AddressInfo).port, host: "127.0.0.1", agent: false, method: "POST", path: "/" },
    (res: http.IncomingMessage) => {
      res.resume();
      res.on("end", () => resolve());
    },
  );
  req.write("aa");
  note("after the first write");
  setTimeout(() => {
    req.write("bb");
    note("after the second write");
    req.end();
    note("after end");
  }, 5);
});
await new Promise<void>((resolve) => collect.close(() => resolve()));

note("== flushHeaders");
const late = bodyServer();
await new Promise<void>((resolve) => late.listen(0, "127.0.0.1", resolve));
await new Promise<void>((resolve) => {
  const req = http.request(
    { port: (late.address() as AddressInfo).port, host: "127.0.0.1", agent: false, method: "POST", path: "/" },
    (res: http.IncomingMessage) => {
      res.resume();
      res.on("end", () => resolve());
    },
  );
  req.flushHeaders();
  note("after flushHeaders");
  setTimeout(() => {
    req.end("zz");
    note("after end");
  }, 5);
});
await new Promise<void>((resolve) => late.close(() => resolve()));

note("== connect and upgrade");
const tunnel = net.createServer((socket: net.Socket) => {
  socket.on("data", () => socket.write("HTTP/1.1 200 Connection Established\r\n\r\n"));
});
await new Promise<void>((resolve) => tunnel.listen(0, "127.0.0.1", resolve));
let finishBefore = 0;
const countFinish = (msg: any): void => {
  finishBefore++;
};
dc.subscribe("http.client.response.finish", countFinish);
await new Promise<void>((resolve) => {
  const req = http.request({
    port: (tunnel.address() as AddressInfo).port,
    host: "127.0.0.1",
    agent: false,
    method: "CONNECT",
    path: "example.test:80",
  });
  req.on("connect", (res: http.IncomingMessage, socket: net.Socket) => {
    note(`connect pause=${res.statusCode} publishedAfterHandover=${finishBefore}`);
    socket.destroy();
    resolve();
  });
  req.on("error", (e: Error) => note(`connect error ${e.message}`));
  req.end();
});
await new Promise<void>((resolve) => tunnel.close(() => resolve()));
const switcher = net.createServer((socket: net.Socket) => {
  socket.on("data", () =>
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
    ),
  );
});
await new Promise<void>((resolve) => switcher.listen(0, "127.0.0.1", resolve));
await new Promise<void>((resolve) => {
  const req = http.request({
    port: (switcher.address() as AddressInfo).port,
    host: "127.0.0.1",
    agent: false,
    path: "/ws",
  });
  req.on("upgrade", (res: http.IncomingMessage, socket: net.Socket) => {
    note(`upgrade status=${res.statusCode} publishedAfterHandover=${finishBefore}`);
    socket.destroy();
    resolve();
  });
  req.on("error", (e: Error) => note(`upgrade error ${e.message}`));
  req.end();
});
await new Promise<void>((resolve) => switcher.close(() => resolve()));
dc.unsubscribe("http.client.response.finish", countFinish);

note("== request errors");
await new Promise<void>((resolve) => {
  const req = http.request({ port: 1, host: "127.0.0.1", agent: false, path: "/" });
  req.on("error", (e: NodeJS.ErrnoException) => {
    note(`refused ${e.code} sameError=${errorObj === e} sameRequest=${errorReq === req}`);
    resolve();
  });
  req.end();
});
const rude = net.createServer((socket: net.Socket) => socket.destroy());
await new Promise<void>((resolve) => rude.listen(0, "127.0.0.1", resolve));
await new Promise<void>((resolve) => {
  const req = http.request({
    port: (rude.address() as AddressInfo).port,
    host: "127.0.0.1",
    agent: false,
    path: "/",
  });
  req.on("error", (e: NodeJS.ErrnoException) => {
    note(`hangup ${e.code} sameError=${errorObj === e}`);
    resolve();
  });
  req.end();
});
await new Promise<void>((resolve) => rude.close(() => resolve()));
await new Promise<void>((resolve) => {
  const req = http.request({ port: 1, host: "127.0.0.1", agent: false, path: "/" });
  req.on("error", (e: Error) => {
    note(`destroy ${e.message} sameError=${errorObj === e}`);
  });
  req.on("close", () => resolve());
  req.destroy(new Error("given"));
});

note("== tls server socket");
const certDir = "tests/fixtures/server/certs/";
let tlsHandler = 0;
const tlsServer = tls.createServer(
  {
    cert: readFileSync(certDir + "localhost.pem"),
    key: readFileSync(certDir + "localhost-key.pem"),
  },
  (socket: tls.TLSSocket) => {
    tlsHandler++;
    socket.end("bye");
  },
);
await new Promise<void>((resolve) => tlsServer.listen(0, "127.0.0.1", resolve));
await new Promise<void>((resolve) => {
  const client = tls.connect(
    { host: "127.0.0.1", port: (tlsServer.address() as AddressInfo).port, ca: readFileSync(certDir + "ca.pem") },
    () => {
      client.on("data", () => {});
      client.on("end", () => resolve());
    },
  );
  client.on("error", () => resolve());
});
await new Promise<void>((resolve) => setTimeout(resolve, 20));
note(`tls handler=${tlsHandler}`);
await new Promise<void>((resolve) => tlsServer.close(() => resolve()));

note("== listen forms");
const listenServer = net.createServer();
await new Promise<void>((resolve) => listenServer.listen(0, "127.0.0.1", resolve));
await new Promise<void>((resolve) => listenServer.close(() => resolve()));
const extra = net.createServer();
await new Promise<void>((resolve) => extra.listen(0, resolve));
await new Promise<void>((resolve) => extra.close(() => resolve()));
const sockPath = `${os.tmpdir()}/scriptc-dc-listen-${process.pid}.sock`;
const pathServer = net.createServer();
await new Promise<void>((resolve) => pathServer.listen(sockPath, resolve));
await new Promise<void>((resolve) => pathServer.close(() => resolve()));
const bag: any = { port: 0 };
const bagServer = net.createServer();
await new Promise<void>((resolve) => bagServer.listen(bag, resolve));
note(`optionsObjectIsTheBag=${listenOptions === bag} started=${listenStarted} ended=${listenEnded}`);
await new Promise<void>((resolve) => bagServer.close(() => resolve()));

note("== close inside asyncEnd");
const closing = net.createServer();
const onAsyncEnd = (msg: any): void => {
  if (msg.server === closing) msg.server.close();
};
dc.subscribe("tracing:net.server.listen:asyncEnd", onAsyncEnd);
let closedFromAsyncEnd = false;
await new Promise<void>((resolve) => {
  closing.on("close", () => {
    closedFromAsyncEnd = true;
    resolve();
  });
  closing.listen(0, "127.0.0.1");
});
dc.unsubscribe("tracing:net.server.listen:asyncEnd", onAsyncEnd);
note(`closedFromAsyncEnd=${closedFromAsyncEnd} listening=${closing.listening}`);

note("== destroy inside client.socket");
const doomed = net.createServer((socket: net.Socket) => {
  socket.destroy();
});
await new Promise<void>((resolve) => doomed.listen(0, "127.0.0.1", resolve));
let announced = 0;
const onClientSocket = (msg: any): void => {
  announced++;
  msg.socket.destroy();
};
const lookup = (
  host: string,
  opts: unknown,
  cb: (
    err: NodeJS.ErrnoException | null,
    addresses: { address: string; family: number }[],
  ) => void,
): void => {
  cb(null, [{ address: "127.0.0.1", family: 4 }]);
};
dc.unsubscribe("net.server.socket", onServerSocket);
dc.subscribe("net.client.socket", onClientSocket);
const doomedSocket = net.connect({
  port: (doomed.address() as AddressInfo).port,
  host: "example.test",
  autoSelectFamily: true,
  lookup: lookup,
});
doomedSocket.on("error", () => {});
await new Promise<void>((resolve) => setTimeout(resolve, 50));
dc.unsubscribe("net.client.socket", onClientSocket);
dc.subscribe("net.server.socket", onServerSocket);
note(`announced=${announced}`);
await new Promise<void>((resolve) => doomed.close(() => resolve()));

note("== listen error");
const holder = net.createServer();
await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
listenEnded = 0;
const busy = net.createServer();
await new Promise<void>((resolve) => {
  busy.on("error", (e: NodeJS.ErrnoException) => {
    note(`busy ${e.code} sameError=${listenErr === e} ended=${listenEnded}`);
    resolve();
  });
  busy.listen((holder.address() as AddressInfo).port, "127.0.0.1");
});
await new Promise<void>((resolve) => holder.close(() => resolve()));

note("== dgram");
const udp = dgram.createSocket("udp4");
note(`udp4 sameSocket=${udpSocket === udp}`);
await new Promise<void>((resolve) => udp.bind(0, "127.0.0.1", () => udp.close(resolve)));
const udp6 = dgram.createSocket({ type: "udp6" });
await new Promise<void>((resolve) => udp6.bind(0, "::1", () => udp6.close(resolve)));
note(`published=${udpSockets}`);

note("== no subscribers");
dc.unsubscribe("udp.socket", onUdpSocket);
const quiet = dgram.createSocket("udp4");
await new Promise<void>((resolve) => quiet.bind(0, "127.0.0.1", () => quiet.close(resolve)));
note(`published=${udpSockets}`);

console.log(log.join("\n"));
