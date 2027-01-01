import * as fs from "node:fs";
import * as http2 from "node:http2";

const server = http2.createServer();

function attempt(label: string, fn: () => void): void {
  try {
    fn();
    console.log(label, "ok");
  } catch (error) {
    const e = error as Error & { code?: string };
    console.log(label, "throw", e.constructor.name, e.code, e.message);
  }
}

attempt("noargs", () => server.updateSettings());
attempt("undefined", () => server.updateSettings(undefined));
attempt("null", () => server.updateSettings(null));
attempt("number", () => server.updateSettings(42));
attempt("string", () => server.updateSettings("abc"));
attempt("boolean", () => server.updateSettings(true));
attempt("array", () => server.updateSettings([{ maxFrameSize: 20000 }]));
attempt("empty", () => server.updateSettings({}));
attempt("unknown member", () => server.updateSettings({ bogus: 1 }));
attempt("headerTableSize negative", () => server.updateSettings({ headerTableSize: -1 }));
attempt("headerTableSize string", () => server.updateSettings({ headerTableSize: "x" }));
attempt("maxFrameSize low", () => server.updateSettings({ maxFrameSize: 100 }));
attempt("maxFrameSize high", () => server.updateSettings({ maxFrameSize: 16777216 }));
attempt("initialWindowSize high", () => server.updateSettings({ initialWindowSize: 2147483648 }));
attempt("maxConcurrentStreams negative", () => server.updateSettings({ maxConcurrentStreams: -1 }));
attempt("maxHeaderListSize string", () => server.updateSettings({ maxHeaderListSize: "x" }));
attempt("maxHeaderSize negative", () => server.updateSettings({ maxHeaderSize: -1 }));
attempt("enablePush number", () => server.updateSettings({ enablePush: 1 }));
attempt("enableConnectProtocol string", () =>
  server.updateSettings({ enableConnectProtocol: "x" }),
);

const reads: string[] = [];
server.updateSettings({
  get maxFrameSize() {
    reads.push("maxFrameSize");
    return 20000;
  },
  get headerTableSize() {
    reads.push("headerTableSize");
    return 8192;
  },
  get enablePush() {
    reads.push("enablePush");
    return false;
  },
  get customSettings() {
    reads.push("customSettings");
    return undefined;
  },
  other: 1,
});
console.log("read order", reads.join(","));

const pick = (s: any): string =>
  `window=${s.initialWindowSize} frame=${s.maxFrameSize} table=${s.headerTableSize} push=${s.enablePush} streams=${s.maxConcurrentStreams} connect=${s.enableConnectProtocol}`;

type Settings = Parameters<typeof server.updateSettings>[0];

function connectOnce(
  target: http2.Http2Server,
): Promise<{ remote: string; local: string; atSession: string }> {
  return new Promise((resolve) => {
    let atSession = "";
    target.once("session", (session) => {
      atSession = pick(session.localSettings);
      session.once("localSettings", (record) => {
        setTimeout(() => {
          const remote = pick(client.remoteSettings);
          const local = pick(record);
          session.close();
          resolve({ remote, local, atSession });
        }, 50);
      });
    });
    const client = http2.connect(
      `http://127.0.0.1:${(target.address() as { port: number }).port}`,
    );
    client.on("error", () => {});
  });
}

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

{
  const session = await connectOnce(server);
  console.log("first remote", session.remote);
  console.log("first local", session.local);
  console.log("first at session", session.atSession);
}

server.updateSettings({ maxFrameSize: 30000 });
server.updateSettings({ initialWindowSize: 5000 });
console.log("merged remote", (await connectOnce(server)).remote);

server.updateSettings({ headerTableSize: undefined } as Settings);
console.log("undefined remote", (await connectOnce(server)).remote);

server.updateSettings({ headerTableSize: 8192 });
const deleting: any = {};
Object.defineProperty(deleting, "poison", {
  get() {
    delete deleting.headerTableSize;
    return 1;
  },
  enumerable: true,
});
deleting.headerTableSize = 8192;
attempt("deleting key", () => server.updateSettings(deleting));
console.log("deleting remote", (await connectOnce(server)).remote);

const promoting: any = {};
Object.defineProperty(promoting, "poison", {
  get() {
    Object.defineProperty(promoting, "headerTableSize", {
      value: 1024,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    return 1;
  },
  enumerable: true,
});
Object.defineProperty(promoting, "headerTableSize", {
  value: 1024,
  enumerable: false,
  configurable: true,
  writable: true,
});
attempt("promoted key", () => server.updateSettings(promoting));
console.log("promoted remote", (await connectOnce(server)).remote);

server.updateSettings({ initialWindowSize: 7000.9 });
console.log("fraction remote", (await connectOnce(server)).remote);

server.updateSettings({ headerTableSize: Number.NaN });
console.log("nan remote", (await connectOnce(server)).remote);

const inherited = Object.create({ maxFrameSize: 40000 }) as Settings;
Object.defineProperty(inherited, "initialWindowSize", { value: 9000, enumerable: false });
server.updateSettings(inherited);
console.log("hidden remote", (await connectOnce(server)).remote);

server.once("session", (session) => {
  const before = pick(session.localSettings);
  server.updateSettings({ maxFrameSize: 50000 });
  session.once("localSettings", (record) => {
    console.log("live before", before);
    console.log("live after", pick(record));
    session.close();
  });
});
{
  const client = http2.connect(
    `http://127.0.0.1:${(server.address() as { port: number }).port}`,
  );
  client.on("error", () => {});
  await new Promise<void>((resolve) => client.once("close", () => resolve()));
}
console.log("next remote", (await connectOnce(server)).remote);

let thrownReads = 0;
try {
  server.updateSettings({
    get maxConcurrentStreams() {
      thrownReads += 1;
      throw new Error("settings getter threw");
    },
  });
  console.log("throwing getter none");
} catch (error) {
  console.log("throwing getter", (error as Error).message, "reads", thrownReads);
}
console.log("after throw remote", (await connectOnce(server)).remote);

attempt("self member", () => server.updateSettings({ self: server }));
console.log("self member remote", (await connectOnce(server)).remote);

attempt("date", () => server.updateSettings(new Date(0)));
console.log("date remote", (await connectOnce(server)).remote);

const proxied = new Proxy({ maxFrameSize: 19000, initialWindowSize: 3000 }, {});
attempt("proxy", () => server.updateSettings(proxied));
console.log("proxy remote", (await connectOnce(server)).remote);

const typedArray = new Uint8Array(3) as any;
typedArray.headerTableSize = 2048;
attempt("uint8array", () => server.updateSettings(typedArray));
console.log("uint8array remote", (await connectOnce(server)).remote);

server.updateSettings({ headerTableSize: 2048, initialWindowSize: undefined } as Settings);
let reentrantReads = 0;
server.updateSettings({
  get maxFrameSize() {
    if (++reentrantReads === 2) server.updateSettings({ initialWindowSize: 7777 });
    return 20000;
  },
});
console.log("reentrant", reentrantReads, (await connectOnce(server)).remote);

const connecting = http2.createServer({ settings: { enableConnectProtocol: true } });
connecting.updateSettings({ maxFrameSize: 25000 });
await new Promise<void>((resolve) => connecting.listen(0, "127.0.0.1", resolve));
{
  const session = await connectOnce(connecting);
  console.log("connect at session", session.atSession);
  console.log("connect remote", session.remote);
}
await new Promise<void>((resolve) => connecting.close(() => resolve()));

attempt("maxHeaderSize nan", () => server.updateSettings({ maxHeaderSize: Number.NaN }));
console.log("maxHeaderSize nan accepted");

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem", "utf8");
const secure = http2.createSecureServer({ key, cert });
secure.updateSettings({ maxFrameSize: 22000 });
await new Promise<void>((resolve) => {
  secure.listen(0, () => {
    const client = http2.connect(
      `https://localhost:${(secure.address() as { port: number }).port}`,
      { ca },
    );
    client.on("error", () => {});
    client.once("remoteSettings", (record) => {
      console.log("secure remote", pick(record));
      client.close();
      secure.close(() => resolve());
    });
  });
});

server.close(() => console.log("closed"));
