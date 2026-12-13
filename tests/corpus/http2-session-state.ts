import * as http2 from "node:http2";
import * as fs from "node:fs";
import * as tls from "node:tls";
import type { AddressInfo } from "node:net";

const lines: string[] = [];

const state = (label: string, session: http2.Http2Session): void => {
  const s = session.state;
  lines.push(
    `${label} ${s.effectiveLocalWindowSize} ${s.effectiveRecvDataLength} ${s.nextStreamID} ${s.localWindowSize} ${s.lastProcStreamID} ${s.remoteWindowSize} ${s.outboundQueueSize} ${s.deflateDynamicTableSize} ${s.inflateDynamicTableSize}`,
  );
};

const quiet = (label: string, session: http2.Http2Session): void => {
  const s = session.state;
  lines.push(
    `${label} ${s.effectiveLocalWindowSize} ${s.effectiveRecvDataLength} ${s.nextStreamID} ${s.localWindowSize} ${s.lastProcStreamID} ${s.remoteWindowSize} ${s.deflateDynamicTableSize} ${s.inflateDynamicTableSize}`,
  );
};

const windows = (label: string, session: http2.Http2Session): void => {
  const s = session.state;
  lines.push(
    `${label} ${s.effectiveLocalWindowSize} ${s.effectiveRecvDataLength} ${s.localWindowSize} ${s.lastProcStreamID} ${s.remoteWindowSize}`,
  );
};

const keys = (label: string, session: http2.Http2Session): void => {
  lines.push(`${label} ${Object.keys(session.state).join(",")}`);
};

const originText = (set: string[] | undefined): string => {
  if (set === undefined) return "undefined";
  const shown: string[] = [];
  for (const origin of set) shown.push(origin.replace(/:\d+$/, ":PORT"));
  return JSON.stringify(shown);
};

const origins = (label: string, session: http2.Http2Session): void => {
  lines.push(`${label} ${originText(session.originSet as string[] | undefined)}`);
};

await new Promise<void>((resolve) => {
  const server = http2.createServer();
  let serverSession: http2.Http2Session | undefined;
  server.on("session", (session) => {
    serverSession = session;
    keys("h2c srv session keys", session);
    quiet("h2c srv session", session);
  });
  server.on("stream", (stream) => {
    let bytes = 0;
    stream.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
    });
    stream.on("end", () => {
      windows(`h2c srv read ${bytes}`, stream.session);
      stream.respond({ ":status": 200 });
      stream.end(Buffer.alloc(40000, 0x62));
    });
  });
  server.listen(0, "127.0.0.1", () => {
    const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    lines.push(`h2c cli connecting ${JSON.stringify(client.state)} ${Object.keys(client.state).length}`);
    client.on("connect", () => {
      keys("h2c cli connect keys", client);
      origins("h2c cli originSet", client);
      lines.push(`h2c cli fresh ${client.state === client.state}`);
      setImmediate(() => {
        state("h2c cli idle", client);
        const request = client.request({ ":method": "POST", ":path": "/" });
        lines.push(`h2c cli next ${client.state.nextStreamID}`);
        request.write("hello");
        request.end();
        let bytes = 0;
        request.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
        });
        request.on("end", () => {
          windows(`h2c cli read ${bytes}`, client);
          setTimeout(() => {
            if (serverSession !== undefined) {
              windows("h2c srv settled", serverSession);
              lines.push(`h2c srv queued ${serverSession.state.outboundQueueSize}`);
            }
            client.close();
            lines.push(`h2c cli closed ${Object.keys(client.state).length}`);
            windows("h2c cli closed", client);
            client.destroy();
            lines.push(
              `h2c cli destroyed ${JSON.stringify(client.state)} ${Object.keys(client.state).length}`,
            );
            server.close(() => resolve());
          }, 100);
        });
      });
    });
  });
});

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem", "utf8");
const capClient = (server: http2.Http2SecureServer, done: () => void): void => {
  const client = http2.connect(`https://localhost:${(server.address() as AddressInfo).port}`, { ca });
  let events = 0;
  client.on("origin", () => {
    events += 1;
  });
  client.on("error", (error) => {
    const failure = error as NodeJS.ErrnoException;
    lines.push(`cap cli error ${failure.code} ${failure.message}`);
    lines.push(
      `cap cli error state ${client.destroyed} ${originText(client.originSet as string[] | undefined)} ${Object.keys(client.state).length}`,
    );
  });
  client.on("connect", () => {
    const request = client.request({ ":path": "/cap" });
    request.on("error", (error) => {
      const failure = error as NodeJS.ErrnoException;
      lines.push(`cap req error ${failure.code} ${failure.message}`);
    });
    request.on("close", () => lines.push(`cap req close ${request.rstCode} ${request.destroyed}`));
    request.resume();
    request.end();
    setTimeout(() => {
      const held = client.request({ ":path": "/held" });
      held.on("ready", () => lines.push("cap held ready"));
      held.on("error", (error) => {
        const failure = error as NodeJS.ErrnoException;
        lines.push(`cap held error ${failure.code}`);
      });
      held.on("close", () => lines.push(`cap held close ${held.rstCode}`));
      held.resume();
      held.end();
    }, 20);
  });
  setTimeout(() => {
    lines.push(`cap cli events ${events}`);
    origins("cap cli set", client);
    lines.push(`cap cli destroyed ${client.destroyed}`);
    server.close(() => done());
  }, 300);
};

const many: string[] = [];
for (let i = 0; i < 130; i += 1) many.push(`https://o${i}.example`);

await new Promise<void>((resolve) => {
  const server = http2.createSecureServer({ key, cert });
  server.on("session", (session) => {
    setImmediate(() => origins("tls srv session", session));
  });
  server.on("stream", (stream, headers) => {
    stream.on("error", () => {});
    if (headers[":authority"] === "b.example") {
      stream.respond({ ":status": 421 });
      stream.end();
      return;
    }
    if (headers[":path"] === "/cap") {
      stream.session.on("goaway", (code: number) => lines.push(`cap srv goaway ${code}`));
      stream.session.settings({ maxConcurrentStreams: 1 });
      setTimeout(() => {
        for (const origin of many) stream.session.origin(origin);
      }, 50);
      return;
    }
    if (headers[":path"] === "/held") {
      lines.push("cap srv held sent");
      stream.respond({ ":status": 200 });
      stream.end("held");
      return;
    }
    stream.session.origin("https://A.Example:443/x", "https://b.example");
    stream.session.origin("https://b.example");
    stream.respond({ ":status": 200 });
    stream.end("ok");
  });
  server.listen(0, "127.0.0.1", () => {
    const client = http2.connect(`https://localhost:${(server.address() as AddressInfo).port}`, { ca });
    origins("tls cli connecting", client);
    client.on("connect", () => {
      origins("tls cli connect", client);
      lines.push(`tls cli shape ${Array.isArray(client.originSet)} ${client.originSet === client.originSet}`);
      const first = client.request({ ":path": "/" });
      first.resume();
      first.on("end", () => {
        origins("tls cli framed", client);
        const second = client.request({ ":path": "/", ":authority": "b.example" });
        second.resume();
        second.on("response", (headers: any) => lines.push(`tls cli 421 ${headers[":status"]}`));
        second.on("end", () => {
          origins("tls cli removed", client);
          client.close();
          origins("tls cli closed", client);
          setTimeout(() => {
            origins("tls cli gone", client);
            capClient(server, resolve);
          }, 100);
        });
        second.end();
      });
      first.end();
    });
  });
});

await new Promise<void>((resolve) => {
  const server = http2.createSecureServer({ key, cert });
  server.on("session", (session) => {
    lines.push("bad sni session");
    session.on("error", () => {});
  });
  server.listen(0, "127.0.0.1", () => {
    const socket = tls.connect(
      {
        port: (server.address() as AddressInfo).port,
        host: "127.0.0.1",
        servername: "bad host",
        ca,
        rejectUnauthorized: false,
        ALPNProtocols: ["h2"],
      },
      () => {
        socket.write("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n");
        socket.write(Buffer.from([0, 0, 0, 4, 0, 0, 0, 0, 0]));
        socket.write(Buffer.from([0, 0, 0, 12, 0, 0, 0, 0, 0]));
      },
    );
    socket.on("data", () => {});
    socket.on("error", () => {});
    setTimeout(() => {
      lines.push("bad sni alive");
      socket.end();
      server.close(() => resolve());
    }, 200);
  });
});

for (const line of lines.sort()) console.log(line);
