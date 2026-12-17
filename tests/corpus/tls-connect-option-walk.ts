import * as tls from "node:tls";
import * as https from "node:https";
import * as http2 from "node:http2";
import * as net from "node:net";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cert = readFileSync("tests/fixtures/server/certs/localhost.pem");
const key = readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const ca = readFileSync("tests/fixtures/server/certs/ca.pem");
const wrongCa = readFileSync("tests/fixtures/server/certs/ca2.pem");
const clientCert = readFileSync("tests/fixtures/server/certs/client.pem");
const clientKey = readFileSync("tests/fixtures/server/certs/client-key.pem");
const clientKeyEncrypted = readFileSync(
  "tests/fixtures/server/certs/client-key-encrypted.pem",
  "utf8",
);
const validPaddingPassphrase = "wrong-112";

const ctx = tls.createSecureContext({
  cert: clientCert.toString(),
  key: clientKey.toString(),
  ca: ca.toString(),
} as any);
const bareCtx = tls.createSecureContext();

const server = tls.createServer({ key, cert, ca }, (socket) => {
  socket.on("data", () => {});
  socket.on("error", () => {});
  socket.end();
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as { port: number }).port;

async function connect(label: string, start: (done: () => void) => unknown): Promise<void> {
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    try {
      start(done);
    } catch (error: any) {
      console.log(label, "throws", error.name, error.code, JSON.stringify(error.message));
      done();
    }
  });
}

function report(label: string, client: tls.TLSSocket, done: () => void): void {
  client.on("data", () => {});
  client.on("error", (error: any) => {
    console.log(label, "error", error.code || error.name);
    done();
  });
  client.on("close", done);
}

await connect("context", (done) => {
  const client = tls.connect(port, "127.0.0.1", { servername: "localhost", secureContext: ctx }, () => {
    console.log("context secure", client.authorized, (client.getProtocol() ?? "").slice(0, 4));
  });
  report("context", client, done);
});

await connect("context null", (done) => {
  const client = tls.connect(port, "127.0.0.1", { servername: "localhost", secureContext: null, ca }, () => {
    console.log("context null secure", client.authorized);
  });
  report("context null", client, done);
});

await connect("context and ca", (done) => {
  const client = tls.connect(port, "127.0.0.1", { servername: "localhost", secureContext: ctx, ca: wrongCa }, () => {
    console.log("context and ca secure", client.authorized);
  });
  report("context and ca", client, done);
});

await connect("bare context", (done) => {
  const client = tls.connect(port, "127.0.0.1", { servername: "localhost", secureContext: bareCtx }, () => {
    console.log("bare context secure", client.authorized);
  });
  report("bare context", client, done);
});

await connect("context bad version", (done) => {
  const client = tls.connect(
    port,
    "127.0.0.1",
    { servername: "localhost", secureContext: ctx, minVersion: "bad" as unknown as tls.SecureVersion },
    () => {
      console.log("context bad version secure", client.authorized);
    },
  );
  report("context bad version", client, done);
});

const anyPort: any = port;

await connect("any port", (done) => {
  const client = tls.connect(anyPort, "127.0.0.1", { servername: "localhost", ca }, () => {
    console.log("any port secure", client.authorized);
  });
  report("any port", client, done);
});

await connect("passphrase", (done) => {
  const client = tls.connect(port, "127.0.0.1", { servername: "localhost", ca, passphrase: 5 } as any, () => {
    console.log("passphrase secure", client.authorized);
  });
  report("passphrase", client, done);
});

function probe(label: string, start: () => unknown): void {
  try {
    const value = start();
    console.log(label, "accepted", typeof value);
  } catch (error: any) {
    console.log(label, "throws", error.name, error.code, JSON.stringify(error.message));
  }
}

/** Like probe, for a value the loose `() => unknown` slot cannot carry. */
function make(label: string, start: () => void): void {
  try {
    start();
    console.log(label, "accepted");
  } catch (error: any) {
    console.log(label, "throws", error.name, error.code, JSON.stringify(error.message));
  }
}

probe("getter throws", () =>
  tls.connect(
    port,
    "127.0.0.1",
    {
      ca,
      get ciphers(): string {
        throw new Error("ciphers getter");
      },
    } as any,
  ),
);
probe("passphrase with key", () =>
  tls.connect(port, "127.0.0.1", { ca, cert: clientCert, key: clientKey, passphrase: 5 } as any),
);
probe("context invalid", () => tls.connect(port, "127.0.0.1", { ca, secureContext: 5 } as any));
probe("context string", () => tls.connect(port, "127.0.0.1", { ca, secureContext: "x" } as any));
const sockPath = join(tmpdir(), `scriptc-tls-connect-walk-${process.pid}.sock`);
const pathServer = tls.createServer({ key, cert, ca }, (socket) => {
  socket.on("data", () => {});
  socket.on("error", () => {});
  socket.end();
});
await new Promise<void>((resolve) => pathServer.listen(sockPath, resolve));

await connect("path context", (done) => {
  const client = tls.connect(sockPath, { servername: "localhost", secureContext: ctx }, () => {
    console.log("path context secure", client.authorized);
  });
  report("path context", client, done);
});

pathServer.close();

const anyPath: any = sockPath;

probe("any port one argument", () => {
  const client = tls.connect(anyPort);
  client.on("error", () => {});
  client.destroy();
  return client;
});

probe("any port with callback", () => {
  const client = tls.connect(anyPort, () => {});
  client.on("error", () => {});
  client.destroy();
  return client;
});

probe("any path one argument", () => {
  const client = tls.connect(anyPath);
  client.on("error", () => {});
  client.destroy();
  return client;
});

const traps: string[] = [];
const trapOptions: any = new Proxy(
  { port, host: "127.0.0.1", ca, servername: "localhost" },
  {
    ownKeys: (target: any): any => {
      traps.push("ownKeys");
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor: (target: any, key: any): any => {
      traps.push(`gopd:${String(key)}`);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    get: (target: any, key: any): any => {
      traps.push(`get:${String(key)}`);
      return target[key];
    },
    has: (): any => {
      throw new Error("the has trap ran");
    },
  },
);

await connect("trap order", (done) => {
  const client = tls.connect(trapOptions, () => {
    console.log("trap order secure", client.authorized);
  });
  report("trap order", client, done);
});
console.log("traps", traps.slice(0, 9).join(","));

const laterReads: string[] = [];
const reentrant: any = {
  port,
  get probe(): string {
    delete reentrant.probe;
    delete reentrant.later;
    return "probe";
  },
  host: "127.0.0.1",
  ca,
  servername: "localhost",
  get later(): string {
    laterReads.push("later");
    return "x";
  },
};

await connect("mid-walk delete", (done) => {
  const client = tls.connect(reentrant, () => {
    console.log("mid-walk delete secure", client.authorized);
  });
  report("mid-walk delete", client, done);
});
console.log("mid-walk reads", laterReads.length);

const symbolReads: string[] = [];
const symbolKey = Symbol("probe");
const symbolOptions: any = { port, host: "127.0.0.1", ca, servername: "localhost" };
Object.defineProperty(symbolOptions, symbolKey, {
  enumerable: true,
  get: () => {
    symbolReads.push("symbol");
    return "x";
  },
});

await connect("symbol getter", (done) => {
  const client = tls.connect(symbolOptions, () => {
    console.log("symbol getter secure", client.authorized);
  });
  report("symbol getter", client, done);
});
console.log("symbol getter reads", symbolReads.length);

const throwingSymbol = Symbol("throwing");
const throwingOptions: any = { port, host: "127.0.0.1", ca };
Object.defineProperty(throwingOptions, throwingSymbol, {
  enumerable: true,
  get: () => {
    throw new Error("symbol getter");
  },
});

probe("symbol getter throws", () => tls.connect(throwingOptions));

function hostName(): string {
  return "127.0.0.1";
}

await connect("context absent", (done) => {
  const client = tls.connect(
    { port, host: hostName(), servername: "localhost", ca, secureContext: undefined },
    () => {
      console.log("context absent secure", client.authorized);
    },
  );
  report("context absent", client, done);
});

probe("passphrase wrong", () =>
  tls.connect(port, "127.0.0.1", {
    cert: clientCert,
    key: clientKeyEncrypted,
    passphrase: "wrong",
  }),
);
probe("passphrase wrong valid padding", () =>
  tls.connect(port, "127.0.0.1", {
    cert: clientCert,
    key: clientKeyEncrypted,
    passphrase: validPaddingPassphrase,
  }),
);
probe("passphrase absent", () =>
  tls.connect(port, "127.0.0.1", { cert: clientCert, key: clientKeyEncrypted }),
);
await connect("passphrase decrypts", (done) => {
  const client = tls.connect(
    port,
    "127.0.0.1",
    { servername: "localhost", ca, cert: clientCert, key: clientKeyEncrypted, passphrase: "scriptc test pass" },
    () => {
      console.log("passphrase decrypts secure", client.authorized);
    },
  );
  report("passphrase decrypts", client, done);
});
probe("context encrypted key", () =>
  tls.createSecureContext({ cert: clientCert, key: clientKeyEncrypted }),
);
probe("server encrypted key", () =>
  tls.createServer({ cert, key: clientKeyEncrypted }, () => {}),
);

const httpsServerOptions: any = { cert, key: clientKeyEncrypted, requestTimeout: 1000 };
probe("https server encrypted key", () =>
  https.createServer(httpsServerOptions, () => {}),
);

const h2ServerOptions: any = { cert, key: clientKeyEncrypted };
probe("h2 server encrypted key", () => http2.createSecureServer(h2ServerOptions));

make("context passphrase", () => {
  tls.createSecureContext({ cert: clientCert, key: clientKeyEncrypted, passphrase: "scriptc test pass" } as any);
});
make("context wrong passphrase", () => {
  tls.createSecureContext({ cert: clientCert, key: clientKeyEncrypted, passphrase: "wrong" } as any);
});
make("context wrong passphrase valid padding", () => {
  tls.createSecureContext({ cert: clientCert, key: clientKeyEncrypted, passphrase: validPaddingPassphrase } as any);
});
make("context passphrase without key", () => {
  tls.createSecureContext({ cert: clientCert, passphrase: 5 } as any);
});
probe("key only wrong passphrase", () =>
  tls.connect(port, "127.0.0.1", { key: clientKeyEncrypted, passphrase: "wrong" } as any),
);
probe("key only absent passphrase", () =>
  tls.connect(port, "127.0.0.1", { key: clientKeyEncrypted } as any),
);
await connect("key only", (done) => {
  const client = tls.connect(port, "127.0.0.1", { servername: "localhost", ca, key: clientKey }, () => {
    console.log("key only secure", client.authorized);
  });
  report("key only", client, done);
});
await connect("cert only", (done) => {
  const client = tls.connect(port, "127.0.0.1", { servername: "localhost", ca, cert: clientCert }, () => {
    console.log("cert only secure", client.authorized);
  });
  report("cert only", client, done);
});

const certOnlyContext = tls.createSecureContext({ cert: clientCert, ca } as any);
await connect("context cert only", (done) => {
  const client = tls.connect(port, "127.0.0.1", { servername: "localhost", secureContext: certOnlyContext }, () => {
    console.log("context cert only secure", client.authorized);
  });
  report("context cert only", client, done);
});

const olderProtocolsContext = tls.createSecureContext({ maxVersion: "TLSv1.1" } as any);
await connect("context older protocols", (done) => {
  const client = tls.connect(port, "127.0.0.1", { servername: "localhost", secureContext: olderProtocolsContext });
  report("context older protocols", client, done);
});

const positionalTraps: string[] = [];
const positionalProxy: any = new Proxy(
  { ca, servername: "localhost" },
  {
    ownKeys: (target: any): any => {
      positionalTraps.push("ownKeys");
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor: (target: any, key: any): any => {
      positionalTraps.push(`gopd:${String(key)}`);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    get: (target: any, key: any): any => {
      positionalTraps.push(`get:${String(key)}`);
      return target[key];
    },
    has: (): any => {
      throw new Error("the has trap ran");
    },
  },
);

await connect("positional proxy", (done) => {
  const client = tls.connect(anyPort, "127.0.0.1", positionalProxy, () => {
    console.log("positional proxy secure", client.authorized);
  });
  report("positional proxy", client, done);
});
console.log("positional traps", positionalTraps.slice(0, 8).join(","));

probe("bad port wrong passphrase", () =>
  tls.connect(70000, "127.0.0.1", {
    cert: clientCert,
    key: clientKeyEncrypted,
    passphrase: "wrong",
  }),
);
probe("bad port passphrase", () =>
  tls.connect(70000, "127.0.0.1", {
    cert: clientCert,
    key: clientKeyEncrypted,
    passphrase: "scriptc test pass",
  }),
);

const echoServer = net.createServer((socket) => {
  socket.on("data", (d: Buffer) => socket.write(d));
});
await new Promise<void>((resolve) => echoServer.listen(0, "127.0.0.1", resolve));
const echoPort = (echoServer.address() as { port: number }).port;
const rawSocket = net.connect(echoPort, "127.0.0.1");
await new Promise<void>((resolve) => rawSocket.on("connect", resolve));
try {
  tls.connect({ socket: rawSocket, cert: clientCert, key: clientKeyEncrypted, passphrase: "wrong" });
  console.log("caller socket accepted");
} catch (error: any) {
  console.log("caller socket throws", error.name, error.code);
}
console.log("caller socket state", rawSocket.destroyed, rawSocket.readyState);
const echoed = await new Promise<string>((resolve) => {
  rawSocket.once("data", (d: Buffer) => resolve(d.toString()));
  rawSocket.write("ping");
});
console.log("caller socket echo", echoed);
rawSocket.end();
await new Promise<void>((resolve) => rawSocket.on("close", () => resolve()));
echoServer.close();

const evaluation: string[] = [];
function orderedContext(): tls.SecureContext {
  evaluation.push("context");
  return tls.createSecureContext({ ca });
}
function orderedServername(): string {
  evaluation.push("servername");
  return "localhost";
}
await connect("context order", (done) => {
  const client = tls.connect(
    port,
    "127.0.0.1",
    { secureContext: orderedContext(), servername: orderedServername() },
    () => {
      console.log("context order secure", client.authorized);
    },
  );
  console.log("context order", evaluation.join(","));
  report("context order", client, done);
});

server.close();
