import * as http2 from "node:http2";
import * as tls from "node:tls";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";

const key = readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = readFileSync("tests/fixtures/server/certs/ca.pem");

const serverLines: string[] = [];
const clientLines: string[] = [];
const flush = (): void => {
  for (const line of serverLines) console.log(`server ${line}`);
  for (const line of clientLines) console.log(`client ${line}`);
  serverLines.length = 0;
  clientLines.length = 0;
};

const server = http2.createSecureServer({ key, cert, unknownProtocolTimeout: 50 });
server.on("secureConnection", (socket) => {
  serverLines.push(`secureConnection encrypted=${socket.encrypted}`);
});
server.on("session", () => serverLines.push("session"));
server.on("stream", () => serverLines.push("stream"));
server.on("unknownProtocol", (socket) => {
  serverLines.push(
    `unknown encrypted=${socket.encrypted} alpn=${String(socket.alpnProtocol)} ` +
      `destroyed=${socket.destroyed}`,
  );
  socket.on("close", () => serverLines.push("unknown close"));
  socket.destroy();
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const port = (server.address() as AddressInfo).port;

await new Promise<void>((done) => {
  const client = tls.connect({ port, host: "127.0.0.1", servername: "localhost", ca });
  client.on("secureConnect", () => {
    clientLines.push(`secureConnect alpn=${String(client.alpnProtocol)}`);
  });
  client.on("data", () => clientLines.push("data"));
  client.on("error", (err) => clientLines.push(`error ${err.message}`));
  client.on("close", () => {
    clientLines.push("close");
    done();
  });
  setTimeout(() => client.destroy(), 300);
});
flush();

let timeoutReads = 0;
const getterOptions: any = { cert, key };
Object.defineProperty(getterOptions, "unknownProtocolTimeout", {
  get() {
    timeoutReads += 1;
    return 25;
  },
  enumerable: true,
});
const withGetter = http2.createSecureServer(getterOptions);
withGetter.close();
console.log(`server getter reads=${timeoutReads} built=${withGetter !== null}`);

let inheritedReads = 0;
const inheritedProto: any = {};
Object.defineProperty(inheritedProto, "unknownProtocolTimeout", {
  get() {
    inheritedReads += 1;
    return 25;
  },
  enumerable: true,
});
const inheritedOptions: any = Object.create(inheritedProto);
inheritedOptions.cert = cert;
inheritedOptions.key = key;
const withInherited = http2.createSecureServer(inheritedOptions);
withInherited.close();
console.log(`server inherited reads=${inheritedReads} built=${withInherited !== null}`);

let hiddenReads = 0;
const hiddenOptions: any = { cert, key };
Object.defineProperty(hiddenOptions, "unknownProtocolTimeout", {
  get() {
    hiddenReads += 1;
    return 25;
  },
  enumerable: false,
});
const withHidden = http2.createSecureServer(hiddenOptions);
withHidden.close();
console.log(`server hidden reads=${hiddenReads} built=${withHidden !== null}`);

const throwingOptions: any = { cert, key };
Object.defineProperty(throwingOptions, "unknownProtocolTimeout", {
  get() {
    throw new Error("timeout getter threw");
  },
  enumerable: true,
});
try {
  http2.createSecureServer(throwingOptions);
  console.log("server throwing accepted");
} catch (error) {
  console.log(`server throwing ${(error as Error).message}`);
}

const rangeOptions: any = { cert, key };
Object.defineProperty(rangeOptions, "unknownProtocolTimeout", {
  get() {
    return -1;
  },
  enumerable: true,
});
try {
  http2.createSecureServer(rangeOptions);
  console.log("server range accepted");
} catch (error) {
  const failure = error as NodeJS.ErrnoException;
  console.log(`server range ${failure.code} | ${failure.message}`);
}

const bare = http2.createSecureServer({ key, cert, unknownProtocolTimeout: 50 });
await new Promise<void>((done) => bare.listen(0, "127.0.0.1", done));
await new Promise<void>((done) => {
  let received = "";
  const client = tls.connect({
    port: (bare.address() as AddressInfo).port,
    host: "127.0.0.1",
    servername: "localhost",
    ca,
  });
  client.on("data", (chunk: Buffer) => {
    received += chunk.toString();
  });
  client.on("error", (err) => clientLines.push(`error ${err.message}`));
  client.on("close", () => {
    clientLines.push(`close text=${JSON.stringify(received)}`);
    done();
  });
  setTimeout(() => client.destroy(), 500);
});
flush();

const dual = http2.createSecureServer({ key, cert, allowHTTP1: true });
dual.on("request", (request, response) => response.end("served"));
dual.on("unknownProtocol", () => serverLines.push("dual unknown"));
await new Promise<void>((done) => dual.listen(0, "127.0.0.1", done));
await new Promise<void>((done) => {
  let received = "";
  const client = tls.connect({
    port: (dual.address() as AddressInfo).port,
    host: "127.0.0.1",
    servername: "localhost",
    ca,
  });
  client.on("secureConnect", () => {
    clientLines.push(`secureConnect alpn=${String(client.alpnProtocol)}`);
    client.write("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
  });
  client.on("data", (chunk: Buffer) => {
    received += chunk.toString();
  });
  client.on("error", (err) => clientLines.push(`error ${err.message}`));
  client.on("close", () => {
    const status = received.split("\r\n", 1)[0] ?? "";
    const body = received.slice(received.indexOf("\r\n\r\n") + 4);
    clientLines.push(`close status=${JSON.stringify(status)} body=${JSON.stringify(body)}`);
    done();
  });
  setTimeout(() => client.destroy(), 500);
});
flush();

const early = http2.createSecureServer({ key, cert, unknownProtocolTimeout: 5000 });
await new Promise<void>((done) => early.listen(0, "127.0.0.1", done));
await new Promise<void>((done) => {
  const client = tls.connect({
    port: (early.address() as AddressInfo).port,
    host: "127.0.0.1",
    servername: "localhost",
    ca,
  });
  client.on("secureConnect", () => client.destroy());
  client.on("error", () => {});
  client.on("close", () => {
    clientLines.push("close before the timeout");
    done();
  });
});
flush();
await new Promise<void>((done) => early.close(() => done()));

await new Promise<void>((done) => server.close(() => done()));
await new Promise<void>((done) => bare.close(() => done()));
await new Promise<void>((done) => dual.close(() => done()));
